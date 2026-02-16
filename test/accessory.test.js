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

    it('should set current position to 0 if default DpType4Id101 is 5', async () => {
      httpStub.callsFake((opts, cb) => {
        assert.ok(opts.path.includes('Status%2010'));
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"StatusSNS":{"TuyaSNS":{"DpType4Id101":5}}}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      plugin = createPlugin();
      await plugin.syncInitialState();

      assert.strictEqual(plugin.currentPosition, 0);
      assert.strictEqual(plugin.targetPosition, 0);
      assert.ok(mockService.updateCharacteristic.calledWith('CurrentPosition', 0));
    });

    it('should set current position to 0 if custom tuyaHomeKey and tuyaHomeValue match', async () => {
      httpStub.callsFake((opts, cb) => {
        assert.ok(opts.path.includes('Status%2010'));
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"StatusSNS":{"TuyaSNS":{"DpType1Id100":1}}}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      plugin = createPlugin({ ip: '1.2.3.4', tuyaHomeKey: 'DpType1Id100', tuyaHomeValue: 1 });
      await plugin.syncInitialState();

      assert.strictEqual(plugin.currentPosition, 0);
      assert.strictEqual(plugin.targetPosition, 0);
      assert.ok(mockService.updateCharacteristic.calledWith('CurrentPosition', 0));
    });

    it('should set current position to 100 if DpType4Id101 is NOT 5', async () => {
      httpStub.callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"StatusSNS":{"TuyaSNS":{"DpType4Id101":1}}}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      plugin = createPlugin();
      await plugin.syncInitialState();

      assert.strictEqual(plugin.currentPosition, 100);
      assert.strictEqual(plugin.targetPosition, 100);
      assert.ok(mockService.updateCharacteristic.calledWith('CurrentPosition', 100));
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
      assert.strictEqual(plugin.currentPosition, 0);
    });

    it('should fallback to 100 if payload does not contain StatusSNS', async () => {
      httpStub.callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"TuyaSend":"Done"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      plugin = createPlugin();
      await plugin.syncInitialState();

      assert.strictEqual(plugin.currentPosition, 100);
      assert.strictEqual(plugin.targetPosition, 100);
      assert.ok(mockService.updateCharacteristic.calledWith('CurrentPosition', 100));
    });

    // Obsolete stateCommand tests removed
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

    it('should do nothing if already at target position', async () => {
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
      assert.strictEqual(plugin.positionState, 0);
    });

    it('should use custom encoded openCommand and closeCommand if provided', async () => {
      plugin = createPlugin({ ip: '1.2.3.4', openCommand: 'TuyaSend4 101,1', closeCommand: 'TuyaSend4 101,0', travelDuration: 2 });
      plugin.currentPosition = 0;
      plugin.targetPosition = 0;

      // Test Opening -> TuyaSend4 101,1
      httpStub.onCall(0).callsFake((opts, cb) => {
        assert.ok(opts.path.includes('TuyaSend4%20101,1'));
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"TuyaSend":"Done"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      await plugin.handleTargetPositionSet(100);

      // Advance so we can close
      clock.tick(2500);
      assert.strictEqual(plugin.targetPosition, 100);

      // Test Closing -> TuyaSend4 101,0
      httpStub.onCall(1).callsFake((opts, cb) => {
        assert.ok(opts.path.includes('TuyaSend4%20101,0'));
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"TuyaSend":"Done"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      await plugin.handleTargetPositionSet(0);

      // Advance so it closes
      clock.tick(2500);
      assert.strictEqual(plugin.targetPosition, 0);
    });

    it('should send TuyaSend commands twice with 200ms delay if interrupted mid-travel', async () => {
      plugin = createPlugin({ ip: '1.2.3.4', openCommand: 'TuyaSend4 101,1', closeCommand: 'TuyaSend4 101,0', travelDuration: 2 });
      plugin.currentPosition = 0;
      plugin.targetPosition = 0;

      // Start Opening
      httpStub.onCall(0).callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"TuyaSend":"Done"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      await plugin.handleTargetPositionSet(100);

      // We are now mid-travel. Clock has NOT ticked, but `movementTimer` is active and state is INCREASING
      assert.notStrictEqual(plugin.movementTimer, null);

      // Trigger a Close mid-flight. TuyaSend should double-fire.
      httpStub.onCall(1).callsFake((opts, cb) => {
        assert.ok(opts.path.includes('TuyaSend4%20101,0'));
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"TuyaSend":"Done"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });
      httpStub.onCall(2).callsFake((opts, cb) => {
        assert.ok(opts.path.includes('TuyaSend4%20101,0'));
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"TuyaSend":"Done"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      // Execute the interrupted handleTargetPositionSet concurrently with time ticking
      const setPromise = plugin.handleTargetPositionSet(0);

      // Let the 200ms delay internally resolve
      await clock.tickAsync(250);
      await setPromise;

      assert.strictEqual(httpStub.callCount, 3); // 1 open, 2 close
    });

    it('should respect custom tuyaSendDelay parameter during TuyaSend interrupt', async () => {
      plugin = createPlugin({ ip: '1.2.3.4', openCommand: 'TuyaSend4 101,1', closeCommand: 'TuyaSend4 101,0', travelDuration: 2, tuyaSendDelay: 500 });
      plugin.currentPosition = 0;
      plugin.targetPosition = 0;

      // Start Opening
      httpStub.onCall(0).callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"TuyaSend":"Done"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });
      await plugin.handleTargetPositionSet(100);

      // Trigger Close mid-flight
      httpStub.onCall(1).callsFake((opts, cb) => {
        assert.ok(opts.path.includes('TuyaSend4%20101,0'));
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"TuyaSend":"Done"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });
      httpStub.onCall(2).callsFake((opts, cb) => {
        assert.ok(opts.path.includes('TuyaSend4%20101,0'));
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"TuyaSend":"Done"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      const setPromise = plugin.handleTargetPositionSet(0);

      // Advance by 200ms (the default, which should now NOT be enough)
      await clock.tickAsync(250);
      assert.strictEqual(httpStub.callCount, 2); // 1 open, 1 close. 2nd close pending

      // Advance remaining 250ms+ to cross 500ms
      await clock.tickAsync(300);
      await setPromise;
      assert.strictEqual(httpStub.callCount, 3);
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

  describe('Status 10 Polling', () => {
    beforeEach(() => {
      plugin = createPlugin({ ip: '1.2.3.4', travelDuration: 4 }); // 4 second travel
    });

    it('should query Status 10 every 2 seconds when closing and snap to 0 if default DpType4Id101 is 5', async () => {
      // Start at 100, target 0
      plugin.currentPosition = 100;
      plugin.targetPosition = 100;

      // Stub set target command
      httpStub.onCall(0).callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"POWER":"OFF"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      await plugin.handleTargetPositionSet(0);

      // Advance 1.99 seconds (3 ticks), should not have fired Status 10 yet
      clock.tick(1999);
      assert.strictEqual(httpStub.callCount, 1);

      // Now at 2.0 seconds (4th tick), it should query Status 10
      httpStub.onCall(1).callsFake((opts, cb) => {
        assert.ok(opts.path.includes('Status%2010'));
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"StatusSNS":{"Time":"...","TuyaSNS":{"DpType4Id101":5}}}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      // advance remainder to hit the poll
      await clock.tickAsync(10);

      // Should have cleared the timer and snapped to 0 instantly!
      assert.strictEqual(plugin.movementTimer, null);
      assert.strictEqual(plugin.currentPosition, 0);
      assert.strictEqual(plugin.positionState, plugin.Characteristic.PositionState.STOPPED);
      assert.strictEqual(httpStub.callCount, 2);
    });

    it('should query Status 10 and snap to 0 using custom tuyaHomeKey and tuyaHomeValue', async () => {
      plugin = createPlugin({ ip: '1.2.3.4', travelDuration: 4, tuyaHomeKey: 'DpType1Id100', tuyaHomeValue: 1 });
      plugin.currentPosition = 100;
      plugin.targetPosition = 100;

      httpStub.onCall(0).callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"POWER":"OFF"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      await plugin.handleTargetPositionSet(0);
      clock.tick(1999);

      httpStub.onCall(1).callsFake((opts, cb) => {
        assert.ok(opts.path.includes('Status%2010'));
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"StatusSNS":{"Time":"...","TuyaSNS":{"DpType1Id100":1}}}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      await clock.tickAsync(10);

      assert.strictEqual(plugin.movementTimer, null);
      assert.strictEqual(plugin.currentPosition, 0);
      assert.strictEqual(plugin.positionState, plugin.Characteristic.PositionState.STOPPED);
    });

    it('should silently ignore polling errors mid-travel', async () => {
      plugin.currentPosition = 100;
      plugin.targetPosition = 100;

      httpStub.onCall(0).callsFake((opts, cb) => {
        cb({ statusCode: 200, on: (e, h) => { if (e === 'data') h('{"POWER":"OFF"}'); if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      await plugin.handleTargetPositionSet(0);

      // Make the status 10 drop a 500 error simulating dropped network
      httpStub.onCall(1).callsFake((opts, cb) => {
        cb({ statusCode: 500, on: (e, h) => { if (e === 'end') h(); } }); // 500 triggers retry
        return { on: sinon.stub(), end: sinon.stub() };
      });
      // The retry call
      httpStub.onCall(2).callsFake((opts, cb) => {
        cb({ statusCode: 500, on: (e, h) => { if (e === 'end') h(); } });
        return { on: sinon.stub(), end: sinon.stub() };
      });

      await clock.tickAsync(2000);

      // It should still be moving because error was ignored
      assert.notStrictEqual(plugin.movementTimer, null);
      assert.strictEqual(plugin.targetPosition, 0);

      // Let it finish its natural course to cleanup
      await clock.tickAsync(2000);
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
      await clock.tickAsync(1000);
      assert.strictEqual(plugin.currentPosition, 50);

      // advance remainder
      await clock.tickAsync(1000);
      assert.strictEqual(plugin.currentPosition, 100);
      assert.strictEqual(plugin.positionState, 2); // STOPPED
      assert.strictEqual(plugin.movementTimer, null);
    });

    it('should simulate position over time (closing)', async () => {
      plugin.currentPosition = 100;
      plugin.targetPosition = 100;
      await plugin.handleTargetPositionSet(0);

      // advance 1 second (halfway)
      await clock.tickAsync(1000);
      assert.strictEqual(plugin.currentPosition, 50);

      // advance remainder
      await clock.tickAsync(1000);
      assert.strictEqual(plugin.currentPosition, 0);
      assert.strictEqual(plugin.positionState, 2); // STOPPED
    });

    it('should handle mid-flight direction changes', async () => {
      plugin.currentPosition = 0;
      await plugin.handleTargetPositionSet(100); // Start opening

      // advance 1 second (halfway) -> internal position 50
      await clock.tickAsync(1000);
      assert.strictEqual(plugin.currentPosition, 50);

      // Suddenly request close!
      await plugin.handleTargetPositionSet(0);

      // advance 1 second (halfway of the *NEW* trajectory spanning 2 seconds from 50)
      await clock.tickAsync(1000);
      // It wants to go from 50 to 0 in 2 sec. So at 1sec, it should be 25
      assert.strictEqual(plugin.currentPosition, 25);

      // advance remainder
      await clock.tickAsync(1000);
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
