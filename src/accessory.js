const http = require('http');

class TasmotaTVMount {
  constructor(log, config, api) {
    this.log = log;
    this.config = config;
    this.api = api;

    this.name = config.name || 'TV Mount';
    this.ip = config.ip;
    this.timeout = config.timeout || 5000;
    this.travelDuration = (config.travelDuration || 54) * 1000; // ms
    this.binaryMode = config.binaryMode || false;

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
   * Retrieves the current Power state from Tasmota and initializes
   * the plugin's internal position representation.
   */
  async syncInitialState() {
    try {
      const resp = await this._callApi('/cm?cmnd=Power');
      if (resp && resp.POWER) {
        // ON = Down = Open (100)
        // OFF = Up = Closed (0)
        const isOpen = resp.POWER === 'ON';
        this.currentPosition = isOpen ? 100 : 0;
        this.targetPosition = this.currentPosition;
        this.positionState = this.Characteristic.PositionState.STOPPED;

        this.service.updateCharacteristic(this.Characteristic.CurrentPosition, this.currentPosition);
        this.service.updateCharacteristic(this.Characteristic.TargetPosition, this.targetPosition);
        this.service.updateCharacteristic(this.Characteristic.PositionState, this.positionState);
        this.log.debug(`Initial state synced from device: POWER=${resp.POWER}, Position=${this.currentPosition}`);
      }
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
   * Translates an arbitrary TargetPosition from Homebridge sliding the bar
   * into a binary ON/OFF target, and invokes the movement simulation.
   */
  async handleTargetPositionSet(value) {
    if (!this.ip) throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.RESOURCE_DOES_NOT_EXIST);

    // Map any target sliding value to 0 or 100
    const desiredTarget = value >= 50 ? 100 : 0;

    // Check if we already are where we want to be
    if (this.targetPosition === desiredTarget && this.positionState === this.Characteristic.PositionState.STOPPED) {
      return;
    }

    const command = desiredTarget === 100 ? 'Power%20ON' : 'Power%20OFF';

    try {
      await this._callApi(`/cm?cmnd=${command}`);
    } catch (err) {
      this.log.error(`API request failed: ${err.message}`);
      throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }

    this.targetPosition = desiredTarget;

    if (this.binaryMode) {
      // In binary mode, we skip simulation and snap the UI instantly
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
   * Tracks simulated position over time using travelDuration.
   */
  _startMovementSimulation() {
    if (this.movementTimer) {
      clearInterval(this.movementTimer);
      this.movementTimer = null;
    }

    this.movementTimer = setInterval(() => {
      const elapsed = Date.now() - this.movementStartTime;

      if (elapsed >= this.travelDuration) {
        // We reached the destination
        clearInterval(this.movementTimer);
        this.movementTimer = null;

        this.currentPosition = this.targetPosition;
        this.positionState = this.Characteristic.PositionState.STOPPED;

        this.service.updateCharacteristic(this.Characteristic.CurrentPosition, this.currentPosition);
        this.service.updateCharacteristic(this.Characteristic.PositionState, this.positionState);
        this.log.debug(`Travel complete. Current position snapped to ${this.currentPosition}.`);
      } else {
        // Interpolate current position
        const progressRaw = elapsed / this.travelDuration; // 0.0 to 1.0
        // constrain locally just in case setInterval hicups right at the edge
        const progress = Math.max(0, Math.min(1, progressRaw));

        let currentSimulated;
        if (this.targetPosition > this.startPosition) { // opening
          currentSimulated = this.startPosition + Math.round((100 - this.startPosition) * progress);
        } else { // closing
          currentSimulated = this.startPosition - Math.round(this.startPosition * progress);
        }

        this.currentPosition = currentSimulated;
        this.service.updateCharacteristic(this.Characteristic.CurrentPosition, this.currentPosition);
      }
    }, 500); // UI poll at twice a second
  }

  /**
   * Internal HTTP API wrapper for Tasmota with simple 1-retry logic
   * if the initial request fails. Resolves with parsed JSON.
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
