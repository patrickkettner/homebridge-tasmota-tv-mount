const http = require('http');

class TasmotaTVMount {
  constructor(log, config, api) {
    this.log = log;
    this.config = config;
    this.api = api;

    this.name = config.name || 'TV Mount';
    this.ip = config.ip;
    this.timeout = config.timeout || 5000;
    this.travelDuration = (config.travelDuration || 57) * 1000; // ms
    this.binaryMode = config.binaryMode || false;
    this.openCommand = config.openCommand || 'Power ON';
    this.closeCommand = config.closeCommand || 'Power OFF';
    this.tuyaHomeKey = config.tuyaHomeKey || 'DpType4Id101';
    this.tuyaHomeValue = config.tuyaHomeValue !== undefined ? config.tuyaHomeValue : 5;
    this.tuyaSendDelay = config.tuyaSendDelay !== undefined ? config.tuyaSendDelay : 200;

    if (!this.ip) {
      this.log.error('Missing configuration: ip');
    }

    // State bindings
    this.Service = this.api.hap.Service;
    this.Characteristic = this.api.hap.Characteristic;

    // 0 = decreasing (closing), 1 = increasing (opening), 2 = stopped
    this.positionState = this.Characteristic.PositionState.STOPPED;
    this.currentPosition = 0; // 0 = closed (up), 100 = open (down)
    this.targetPosition = 0;
    this.movementTimer = null;
    this.movementStartTime = 0;
    this.startPosition = 0;

    // Configure service
    this.service = new this.Service.WindowCovering(this.name);

    this.service.getCharacteristic(this.Characteristic.CurrentPosition)
      .onGet(this.handleCurrentPositionGet.bind(this));

    this.service.getCharacteristic(this.Characteristic.TargetPosition)
      .onGet(this.handleTargetPositionGet.bind(this))
      .onSet(this.handleTargetPositionSet.bind(this));

    this.service.getCharacteristic(this.Characteristic.PositionState)
      .onGet(this.handlePositionStateGet.bind(this));

    // Information service
    this.informationService = new this.Service.AccessoryInformation()
      .setCharacteristic(this.Characteristic.Manufacturer, 'Tasmota Custom')
      .setCharacteristic(this.Characteristic.Model, 'TV Mount (Relay)')
      .setCharacteristic(this.Characteristic.SerialNumber, 'ESP-12F-1');

    // Run startup sync
    if (this.ip) {
      this.syncInitialState();
    }
  }

  getServices() {
    return [this.informationService, this.service];
  }

  /**
   * Syncs the initial position using Status 10 telemetry.
   */
  async syncInitialState() {
    try {
      const resp = await this._callApi('/cm?cmnd=Status%2010');

      if (resp && resp.StatusSNS && resp.StatusSNS.TuyaSNS && resp.StatusSNS.TuyaSNS[this.tuyaHomeKey] === this.tuyaHomeValue) {
        // Hardware reports it is fully closed (home)
        this.currentPosition = 0;
      } else {
        // Otherwise assume it is currently deployed / deployed partially
        this.currentPosition = 100;
      }

      this.targetPosition = this.currentPosition;
      this.positionState = this.Characteristic.PositionState.STOPPED;

      this.service.updateCharacteristic(this.Characteristic.CurrentPosition, this.currentPosition);
      this.service.updateCharacteristic(this.Characteristic.TargetPosition, this.targetPosition);
      this.service.updateCharacteristic(this.Characteristic.PositionState, this.positionState);
      this.log.debug(`Initial state synced from device payload, Position=${this.currentPosition}`);
    } catch (err) {
      this.log.error('Failed to sync initial state from device:', err.message);
    }
  }

  handleCurrentPositionGet() {
    return this.currentPosition;
  }

  handleTargetPositionGet() {
    return this.targetPosition;
  }

  handlePositionStateGet() {
    return this.positionState;
  }

  /**
   * Maps UI target values to binary commands and begins traversal.
   */
  async handleTargetPositionSet(value) {
    if (!this.ip) throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.RESOURCE_DOES_NOT_EXIST);

    // Map any target sliding value to 0 or 100
    const desiredTarget = value >= 50 ? 100 : 0;

    // Check if we already are where we want to be
    if (this.targetPosition === desiredTarget && this.positionState === this.Characteristic.PositionState.STOPPED) {
      return;
    }

    const command = desiredTarget === 100 ? this.openCommand : this.closeCommand;
    const encodedCommand = encodeURI(command);
    const isTuyaSend = command.toLowerCase().includes('tuyasend');
    const isCurrentlyMoving = this.positionState !== this.Characteristic.PositionState.STOPPED || this.movementTimer != null;

    try {
      // By awaiting _callApi, we ensure the HTTP roundtrip is fully complete
      // and Tasmota has acknowledged the first command before we begin our delay timer.
      await this._callApi(`/cm?cmnd=${encodedCommand}`);

      if (isTuyaSend && isCurrentlyMoving && !this.binaryMode) {
        // Double-fire TuyaSend commands during active travel: first to stop, second to engage new direction
        await new Promise(resolve => setTimeout(resolve, this.tuyaSendDelay));
        await this._callApi(`/cm?cmnd=${encodedCommand}`);
      }
    } catch (err) {
      this.log.error(`API request failed: ${err.message}`);
      throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }

    this.targetPosition = desiredTarget;

    if (this.binaryMode) {
      if (this.movementTimer) {
        clearInterval(this.movementTimer);
        this.movementTimer = null;
      }
      this.currentPosition = this.targetPosition;
      this.positionState = this.Characteristic.PositionState.STOPPED;

      this.service.updateCharacteristic(this.Characteristic.CurrentPosition, this.currentPosition);
      this.service.updateCharacteristic(this.Characteristic.PositionState, this.positionState);
      this.service.updateCharacteristic(this.Characteristic.TargetPosition, this.targetPosition);
      this.log.debug(`Binary Mode: Target set to ${desiredTarget}, snapping completed immediately.`);
      return;
    }

    this.startPosition = this.currentPosition;
    this.movementStartTime = Date.now();

    this.positionState = desiredTarget === 100
      ? this.Characteristic.PositionState.INCREASING
      : this.Characteristic.PositionState.DECREASING;

    this.service.updateCharacteristic(this.Characteristic.PositionState, this.positionState);
    this.service.updateCharacteristic(this.Characteristic.TargetPosition, this.targetPosition);

    this._startMovementSimulation();
  }

  /**
   * Simulates position travel over time.
   */
  _startMovementSimulation() {
    if (this.movementTimer) {
      clearInterval(this.movementTimer);
      this.movementTimer = null;
    }

    const startTime = Date.now();
    this.startPosition = this.currentPosition;
    let pollCounter = 0;

    this.movementTimer = setInterval(async () => {
      const elapsed = Date.now() - startTime;
      pollCounter++;

      // Every ~2 seconds (4th tick), poll Status 10 for hardware home verification
      if (pollCounter % 4 === 0 && this.positionState === this.Characteristic.PositionState.DECREASING) {
        try {
          const statusResp = await this._callApi('/cm?cmnd=Status%2010');
          if (statusResp && statusResp.StatusSNS && statusResp.StatusSNS.TuyaSNS) {
            if (statusResp.StatusSNS.TuyaSNS[this.tuyaHomeKey] === this.tuyaHomeValue) {
              // Hardware confirmed it reached fully up (Home)
              clearInterval(this.movementTimer);
              this.movementTimer = null;
              this.currentPosition = 0;
              this.positionState = this.Characteristic.PositionState.STOPPED;
              this.service.updateCharacteristic(this.Characteristic.CurrentPosition, this.currentPosition);
              this.service.updateCharacteristic(this.Characteristic.PositionState, this.positionState);
              return;
            }
          }
        } catch (err) {
          this.log.debug(`Status 10 poll failed: ${err.message}`);
        }
      }

      if (elapsed >= this.travelDuration) {
        // We reached the destination
        clearInterval(this.movementTimer);
        this.movementTimer = null;
        this.currentPosition = this.targetPosition;
        this.positionState = this.Characteristic.PositionState.STOPPED;
      } else {
        // Interpolate current position
        const progressRaw = elapsed / this.travelDuration; // 0.0 to 1.0
        // constrain locally just in case setInterval hicups right at the edge
        const progress = Math.min(Math.max(progressRaw, 0), 1); 

        if (this.targetPosition > this.startPosition) { // opening
          this.currentPosition = Math.round(this.startPosition + ((100 - this.startPosition) * progress));
        } else { // closing
          this.currentPosition = Math.round(this.startPosition - (this.startPosition * progress));
        }
      }

      this.service.updateCharacteristic(this.Characteristic.CurrentPosition, this.currentPosition);
      this.service.updateCharacteristic(this.Characteristic.PositionState, this.positionState);
    }, 500); // UI poll at twice a second
  }

  /**
   * Internal HTTP API wrapper with a single retry.
   */
  async _callApi(path, retryCount = 0) {
    return new Promise((resolve, reject) => {
      const reqConfig = {
        hostname: this.ip,
        port: 80,
        path: path,
        method: 'GET',
        timeout: this.timeout
      };

      const req = http.request(reqConfig, (res) => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(body));
            } catch (err) {
              reject(new Error(`Invalid JSON response: ${err.message}`));
            }
          } else {
            if (retryCount < 1) {
              resolve(this._callApi(path, retryCount + 1));
            } else {
              reject(new Error(`HTTP Error ${res.statusCode}: ${body}`));
            }
          }
        });
      });

      req.on('timeout', () => {
        req.destroy();
        if (retryCount < 1) {
          resolve(this._callApi(path, retryCount + 1));
        } else {
          reject(new Error('Request timeout'));
        }
      });

      req.on('error', (err) => {
        if (retryCount < 1) {
          resolve(this._callApi(path, retryCount + 1));
        } else {
          reject(err);
        }
      });

      req.end();
    });
  }
}

module.exports = { TasmotaTVMount };
