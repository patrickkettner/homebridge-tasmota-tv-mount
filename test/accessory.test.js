const assert = require('assert');
const sinon = require('sinon');
const http = require('http');
const { TasmotaTVMount } = require('../src/accessory');

describe('TasmotaTVMount Accessory', () => {
  let mockLog;
  let mockApi;
  let mockService;
  let mockCharacteristic;
  let mockInfoService;
  let plugin;
  let httpStub;
  let clock;

  beforeEach(() => {
    mockLog = { info: sinon.stub(), debug: sinon.stub(), error: sinon.stub() };

    mockCharacteristic = {
      PositionState: { DECREASING: 0, INCREASING: 1, STOPPED: 2 },
      CurrentPosition: 'CurrentPosition',
      TargetPosition: 'TargetPosition',
      Manufacturer: 'Manufacturer',
      Model: 'Model',
      SerialNumber: 'SerialNumber',
    };

    mockService = {
      getCharacteristic: sinon.stub().returns({
        onGet: sinon.stub().returnsThis(),
        onSet: sinon.stub().returnsThis()
      }),
      updateCharacteristic: sinon.stub().returnsThis(),
      setCharacteristic: sinon.stub().returnsThis() // For info service
    };

    mockInfoService = {
      setCharacteristic: sinon.stub().returnsThis()
    };

    mockApi = {
      hap: {
        Service: {
          WindowCovering: sinon.stub().returns(mockService),
          AccessoryInformation: sinon.stub().returns(mockInfoService),
        },
        Characteristic: mockCharacteristic,
        HapStatusError: class HapStatusError extends Error {
          constructor(code) {
            super(`Status: ${code}`); this.code = code;
          }
        },
        HAPStatus: { RESOURCE_DOES_NOT_EXIST: -70402, SERVICE_COMMUNICATION_FAILURE: -70402 }
      }
    };

    // Keep constructors from doing async actions automatically 
    // Wait, TasmotaTVMount DOES do async syncInitialState!
    if (!TasmotaTVMount.prototype.syncInitialState.restore) {
      sinon.stub(TasmotaTVMount.prototype, 'syncInitialState').resolves();
    }

    httpStub = sinon.stub(http, 'request');

    clock = sinon.useFakeTimers();
  });

  afterEach(() => {
    if (TasmotaTVMount.prototype.syncInitialState.restore) {
      TasmotaTVMount.prototype.syncInitialState.restore();
    }
    clock.restore();
    sinon.restore();
  });

  const createPlugin = (config = { name: 'Test', ip: '1.2.3.4' }) => {
    return new TasmotaTVMount(mockLog, config, mockApi);
  };

  describe('Constructor & Setup', () => {
    it('should configure required services', () => {
      plugin = createPlugin();

      const services = plugin.getServices();
      assert.strictEqual(services.length, 2);

      assert.ok(mockService.getCharacteristic.calledWith('CurrentPosition'));
      assert.ok(mockService.getCharacteristic.calledWith('TargetPosition'));
      assert.ok(mockService.getCharacteristic.calledWith(mockCharacteristic.PositionState));
    });

    it('should log error if IP is missing', () => {
      plugin = createPlugin({ name: 'Test' }); // no IP
      assert.ok(mockLog.error.calledWithMatch(/Missing configuration/));
    });

    it('should trigger syncInitialState if IP exists', () => {
      plugin = createPlugin();
      assert.ok(TasmotaTVMount.prototype.syncInitialState.calledOnce);
    });
  });

  describe('Sync Initial State', () => {
    beforeEach(() => {
      TasmotaTVMount.prototype.syncInitialState.restore();
    });

    it('should set current position to 100 if POWER is ON', async () => {
      httpStub.callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"POWER":"ON"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      plugin = createPlugin();
      await plugin.syncInitialState();

      assert.strictEqual(plugin.currentPosition, 100);
      assert.ok(mockService.updateCharacteristic.calledWith('CurrentPosition', 100));
    });

    it('should set current position to 0 if POWER is OFF', async () => {
      httpStub.callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"POWER":"OFF"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      plugin = createPlugin();
      await plugin.syncInitialState();

      assert.strictEqual(plugin.currentPosition, 0);
      assert.ok(mockService.updateCharacteristic.calledWith('CurrentPosition', 0));
    });

    it('should silently catch and log if API fails on init', async () => {
      httpStub.callsFake((opts, cb) => {
        return {
          on: (e, h) => { if (e === 'error') h(new Error('Init fail')); },
          end: sinon.stub()
        };
      });

      plugin = createPlugin();
      // It uses retry internally! Wait, the call is inside createPlugin but we await explicitly
      await plugin.syncInitialState();
      assert.ok(mockLog.error.called);
      assert.ok(mockLog.error.firstCall.args[1].includes('Init fail'));
      assert.strictEqual(plugin.currentPosition, 0); // default
    });
  });

  describe('Get Handlers', () => {
    it('should return correct internal state', () => {
      plugin = createPlugin();
      plugin.currentPosition = 55;
      plugin.targetPosition = 100;
      plugin.positionState = 1;

      assert.strictEqual(plugin.handleCurrentPositionGet(), 55);
      assert.strictEqual(plugin.handleTargetPositionGet(), 100);
      assert.strictEqual(plugin.handlePositionStateGet(), 1);
    });
  });

  describe('Handle Target Position Set', () => {
    beforeEach(() => {
      plugin = createPlugin({ ip: '1.2.3.4', travelDuration: 2 }); // 2 sec travel
    });

    it('should reject if NO IP configured', async () => {
      plugin.ip = null;
      await assert.rejects(plugin.handleTargetPositionSet(100), /Status: -70402/);
    });

    it('should do nothing if requested point is already the target and stopped', async () => {
      plugin.targetPosition = 100;
      plugin.positionState = 2; // STOPPED

      await plugin.handleTargetPositionSet(100);
      assert.ok(httpStub.notCalled);
    });

    it('should trigger opening (100) if requested >= 50', async () => {
      httpStub.callsFake((opts, cb) => {
        assert.ok(opts.path.includes('Power%20ON'));
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"POWER":"ON"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      await plugin.handleTargetPositionSet(50);

      assert.strictEqual(plugin.targetPosition, 100);
      assert.strictEqual(plugin.positionState, 1); // INCREASING
      assert.ok(mockService.updateCharacteristic.calledWith('TargetPosition', 100));
      assert.ok(mockService.updateCharacteristic.calledWith(mockCharacteristic.PositionState, 1));
    });

    it('should trigger closing (0) if requested < 50', async () => {
      plugin.currentPosition = 100;
      plugin.targetPosition = 100;

      httpStub.callsFake((opts, cb) => {
        assert.ok(opts.path.includes('Power%20OFF'));
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"POWER":"OFF"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      await plugin.handleTargetPositionSet(49);

      assert.strictEqual(plugin.targetPosition, 0);
      assert.strictEqual(plugin.positionState, 0); // DECREASING
    });

    it('should throw HapStatusError if API fails', async () => {
      httpStub.callsFake((opts, cb) => {
        return {
          on: (e, h) => { if (e === 'error') h(new Error('Network Fail')); },
          end: sinon.stub()
        };
      });

      await assert.rejects(plugin.handleTargetPositionSet(100), err => err instanceof mockApi.hap.HapStatusError);
    });
  });

  describe('Movement Simulation', () => {
    beforeEach(() => {
      plugin = createPlugin({ ip: '1.2.3.4', travelDuration: 2 }); // 2 sec travel for fast tests

      httpStub.callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"POWER":"ON"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });
    });

    it('should simulate position over time (opening)', async () => {
      plugin.currentPosition = 0;
      await plugin.handleTargetPositionSet(100);

      // advance 1 second (halfway)
      clock.tick(1000);
      assert.strictEqual(plugin.currentPosition, 50);

      // advance remainder
      clock.tick(1000);
      assert.strictEqual(plugin.currentPosition, 100);
      assert.strictEqual(plugin.positionState, 2); // STOPPED
      assert.strictEqual(plugin.movementTimer, null);
    });

    it('should simulate position over time (closing)', async () => {
      plugin.currentPosition = 100;
      plugin.targetPosition = 100;
      await plugin.handleTargetPositionSet(0);

      // advance 1 second (halfway)
      clock.tick(1000);
      assert.strictEqual(plugin.currentPosition, 50);

      // advance remainder
      clock.tick(1000);
      assert.strictEqual(plugin.currentPosition, 0);
      assert.strictEqual(plugin.positionState, 2); // STOPPED
    });

    it('should handle mid-flight direction changes', async () => {
      plugin.currentPosition = 0;
      await plugin.handleTargetPositionSet(100); // Start opening

      // advance 1 second (halfway) -> internal position 50
      clock.tick(1000);
      assert.strictEqual(plugin.currentPosition, 50);

      // Suddenly request close!
      await plugin.handleTargetPositionSet(0);

      // advance 1 second (halfway of the *NEW* trajectory spanning 2 seconds from 50)
      clock.tick(1000);
      // It wants to go from 50 to 0 in 2 sec. So at 1sec, it should be 25
      assert.strictEqual(plugin.currentPosition, 25);

      // advance remainder
      clock.tick(1000);
      assert.strictEqual(plugin.currentPosition, 0);
    });
  });

  describe('Binary Mode (binaryMode = true)', () => {
    beforeEach(() => {
      plugin = createPlugin({ ip: '1.2.3.4', binaryMode: true });

      httpStub.callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"POWER":"ON"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });
    });

    it('should snap instantly when target is set to open (>50)', async () => {
      plugin.currentPosition = 0;
      await plugin.handleTargetPositionSet(100);

      // Verify the states instantly jumped to 100 and STOPPED without hitting clock.tick
      assert.strictEqual(plugin.targetPosition, 100);
      assert.strictEqual(plugin.currentPosition, 100);
      assert.strictEqual(plugin.positionState, 2); // STOPPED

      // Verify characteristics updated correctly
      assert.ok(mockService.updateCharacteristic.calledWith('CurrentPosition', 100));
      assert.ok(mockService.updateCharacteristic.calledWith(mockCharacteristic.PositionState, 2));
    });

    it('should snap instantly when target is set to close (<50)', async () => {
      plugin.currentPosition = 100;
      plugin.targetPosition = 100;

      httpStub.callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"POWER":"OFF"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      await plugin.handleTargetPositionSet(0);

      assert.strictEqual(plugin.targetPosition, 0);
      assert.strictEqual(plugin.currentPosition, 0);
      assert.strictEqual(plugin.positionState, 2); // STOPPED
    });

    it('should instantly stop any active simulation timers if toggled while moving', async () => {
      // Setup a normal plugin to simulate an active timer
      let activePlugin = createPlugin({ ip: '1.2.3.4', binaryMode: false, travelDuration: 10 });
      // We manually add a dummy interval timer as if it was already moving 
      activePlugin.movementTimer = setInterval(() => { }, 10000);

      // Now mutate state to act like binary mode fired on a subsequent command
      activePlugin.binaryMode = true;
      activePlugin.currentPosition = 0;

      await activePlugin.handleTargetPositionSet(100);

      // The old movement timer should naturally be cleared!
      assert.strictEqual(activePlugin.movementTimer, null);
      assert.strictEqual(activePlugin.currentPosition, 100);
    });
  });



  describe('API Retry Logic', () => {
    beforeEach(() => {
      plugin = createPlugin();
      TasmotaTVMount.prototype.syncInitialState.restore();
    });

    it('should retry once on 500 error', async () => {
      httpStub.onCall(0).callsFake((opts, cb) => {
        cb({ statusCode: 500, on: (e, h) => { if (e === 'data') h('Err'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });
      httpStub.onCall(1).callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"POWER":"ON"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      const res = await plugin._callApi('/test');
      assert.deepStrictEqual(res, { POWER: 'ON' });
      assert.strictEqual(httpStub.callCount, 2);
    });

    it('should fail after max retries', async () => {
      httpStub.onCall(0).callsFake((opts, cb) => {
        cb({ statusCode: 500, on: (e, h) => { if (e === 'data') h('Err'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });
      httpStub.onCall(1).callsFake((opts, cb) => {
        cb({ statusCode: 500, on: (e, h) => { if (e === 'data') h('Err'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      await assert.rejects(plugin._callApi('/test'), /HTTP Error 500: Err/);
      assert.strictEqual(httpStub.callCount, 2);
    });

    it('should retry once on request timeout', async () => {
      httpStub.onCall(0).callsFake((opts, cb) => {
        return {
          on: (e, h) => { if (e === 'timeout') h(); },
          end: sinon.stub(),
          destroy: sinon.stub()
        };
      });
      httpStub.onCall(1).callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"POWER":"ON"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      const res = await plugin._callApi('/test');
      assert.deepStrictEqual(res, { POWER: 'ON' });
      assert.strictEqual(httpStub.callCount, 2);
    });

    it('should fail on second timeout passing limit', async () => {
      httpStub.onCall(0).callsFake((opts, cb) => {
        return {
          on: (e, h) => { if (e === 'timeout') h(); },
          end: sinon.stub(),
          destroy: sinon.stub()
        };
      });
      httpStub.onCall(1).callsFake((opts, cb) => {
        return {
          on: (e, h) => { if (e === 'timeout') h(); },
          end: sinon.stub(),
          destroy: sinon.stub()
        };
      });

      await assert.rejects(plugin._callApi('/test'), /Request timeout/);
      assert.strictEqual(httpStub.callCount, 2);
    });

    it('should handle malformed JSON', async () => {
      httpStub.callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('NOT JSON'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      await assert.rejects(plugin._callApi('/test'), /Invalid JSON response/);
    });
  });
});
