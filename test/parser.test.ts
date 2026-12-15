import { describe, expect, it } from 'vitest';
import { parseLine } from '../src/parser';

const good = '{"time_ms":80014,"acc_x":-0.527,"acc_y":-1.293,"acc_z":10.532,"mic":426.1,"amps":2.31,"rpm":1480.0,"temp":31.2,"lock":0,"rsn":0}';

describe('parseLine', () => {
  it('parses a telemetry line', () => {
    const p = parseLine(good);
    expect(p.kind).toBe('telemetry');
    if (p.kind === 'telemetry') {
      expect(p.sample).toEqual({ time_ms: 80014, acc_x: -0.527, acc_y: -1.293, acc_z: 10.532, mic: 426.1, amps: 2.31, rpm: 1480, temp: 31.2, lock: 0, rsn: 0 });
    }
  });

  it('tolerates CRLF and surrounding whitespace', () => {
    expect(parseLine('  ' + good + '\r').kind).toBe('telemetry');
  });

  it('missing lock/rsn are null (unknown), not 0', () => {
    const p = parseLine('{"time_ms":1,"acc_x":0,"acc_y":0,"acc_z":9.8,"mic":1,"amps":1,"rpm":1,"temp":1}');
    expect(p.kind).toBe('telemetry');
    if (p.kind === 'telemetry') expect([p.sample.lock, p.sample.rsn]).toEqual([null, null]);
  });

  it('missing mic/temp are null', () => {
    const p = parseLine('{"time_ms":1,"acc_x":0,"acc_y":0,"acc_z":9.8,"amps":1,"rpm":1}');
    expect(p.kind === 'telemetry' && [p.sample.mic, p.sample.temp]).toEqual([null, null]);
  });

  it('keeps lock and reason on a trip line', () => {
    const p = parseLine(good.replace('"lock":0,"rsn":0', '"lock":1,"rsn":2'));
    expect(p.kind === 'telemetry' && p.sample.lock === 1 && p.sample.rsn === 2).toBe(true);
  });

  it('recognises blackbox lines and strips the bb flag', () => {
    const p = parseLine(good.replace('}', ',"bb":1}'));
    expect(p.kind).toBe('blackbox');
    if (p.kind === 'blackbox') expect('bb' in p.sample).toBe(false);
  });

  it('parses status lines', () => {
    expect(parseLine('{"status":"boot","message":"ESP32 ready"}')).toEqual({ kind: 'status', status: 'boot', message: 'ESP32 ready' });
    expect(parseLine('{"status":"error","message":"IMU init failed"}')).toEqual({ kind: 'status', status: 'error', message: 'IMU init failed' });
  });

  it.each([
    ['empty', ''],
    ['garbage', 'ets Jun  8 2016 00:22:57'],
    ['truncated json', good.slice(0, 40)],
    ['json array', '[1,2,3]'],
    ['json null', 'null'],
    ['unknown status', '{"status":"weird","message":"x"}'],
    ['missing field', '{"time_ms":1,"acc_x":0}'],
    ['string number', good.replace('"amps":2.31', '"amps":"2.31"')],
    ['bad lock value', good.replace('"lock":0', '"lock":7')],
    ['nan literal', good.replace('2.31', 'nan')],
    ['too long', '{"x":"' + 'a'.repeat(3000) + '"}'],
  ])('flags %s as a bad line without throwing', (_name, line) => {
    expect(parseLine(line).kind).toBe('bad');
  });
});

describe('older firmware format', () => {
  const old = '{"time_ms":81863,"acc_x":1.113,"acc_y":-0.113,"acc_z":10.937,"mic":679,"hall":1506,"amps_adc":2494,"rpm":0.0,"ir":1,"temperature":19.5,"lock":0,"rsn":0}';

  it('maps temperature -> temp and derives amps from amps_adc', () => {
    const p = parseLine(old);
    expect(p.kind).toBe('telemetry');
    if (p.kind !== 'telemetry') return;
    expect(p.sample.temp).toBe(19.5);
    expect(p.sample.amps).toBeCloseTo(((2494 - 2600) * 3.3) / 4095 / 0.04, 3);
    expect(p.sample).toMatchObject({ amps_adc: 2494, hall: 1506, ir: 1, lock: 0, rsn: 0, mic: 679 });
    expect('temperature' in p.sample).toBe(false);
  });

  it('uses the calibration passed in', () => {
    const p = parseLine(old.replace('2494', '2700'), { acsZeroAdc: 2500, acsVPerA: 0.1, profile: 'json' });
    expect(p.kind === 'telemetry' && p.sample.amps).toBeCloseTo((200 * 3.3) / 4095 / 0.1, 3);
  });

  it('never overrides temp or amps that are already present', () => {
    const p = parseLine(old.replace('"temperature":19.5', '"temperature":19.5,"temp":25,"amps":3.2'));
    expect(p.kind === 'telemetry' && [p.sample.temp, p.sample.amps]).toEqual([25, 3.2]);
  });

  it('rejects the old format when neither amps nor amps_adc exist', () => {
    expect(parseLine(old.replace('"amps_adc":2494,', '')).kind).toBe('bad');
  });

  it('flags a non-numeric hall/ir as bad', () => {
    expect(parseLine(old.replace('"ir":1', '"ir":"x"')).kind).toBe('bad');
  });

  it('keeps old-format blackbox lines working', () => {
    expect(parseLine(old.replace('}', ',"bb":1}')).kind).toBe('blackbox');
  });

  it('leaves the current format unchanged (no hall/ir/amps_adc keys)', () => {
    const p = parseLine('{"time_ms":1,"acc_x":0,"acc_y":0,"acc_z":9.8,"mic":1,"amps":2.31,"rpm":1,"temp":31.2,"lock":0,"rsn":0}');
    expect(p.kind === 'telemetry' && Object.keys(p.sample).sort()).toEqual(['acc_x', 'acc_y', 'acc_z', 'amps', 'lock', 'mic', 'rpm', 'rsn', 'temp', 'time_ms']);
  });
});

describe('aug4a CSV profile', () => {
  const opts = { acsZeroAdc: 2600, acsVPerA: 0.04, profile: 'aug4a' as const };
  const csv = '123456,0.0123,-0.0056,1.0012,1535,0.123,0';

  it('parses the CSV line and converts g to m/s^2', () => {
    const p = parseLine(csv, opts);
    expect(p.kind).toBe('telemetry');
    if (p.kind !== 'telemetry') return;
    expect(p.sample.time_ms).toBe(123456);
    expect(p.sample.acc_x).toBeCloseTo(0.0123 * 9.80665, 9);
    expect(p.sample.acc_z).toBeCloseTo(1.0012 * 9.80665, 9);
    expect(p.sample).toMatchObject({ hall: 1535, amps: 0.123, rpm: 0, mic: null, temp: null, lock: null, rsn: null });
  });

  it('1 g at rest gives ~0 vibration after the conversion', () => {
    const p = parseLine('1,0,0,1,1500,0,0', opts);
    expect(p.kind === 'telemetry' && Math.hypot(p.sample.acc_x, p.sample.acc_y, p.sample.acc_z) - 9.81).toBeCloseTo(-0.00335, 4);
  });

  it('still parses JSON status lines', () => {
    expect(parseLine('{"status":"boot","message":"System ready"}', opts)).toEqual({ kind: 'status', status: 'boot', message: 'System ready' });
  });

  it.each([
    ['too few fields', '1,2,3,4,5,6'],
    ['too many fields', '1,2,3,4,5,6,7,8'],
    ['header', 'time_ms,acc_x,acc_y,acc_z,hall,amps,rpm'],
    ['non numeric', '1,2,3,4,5,six,7'],
    ['empty field', '1,2,,4,5,6,7'],
    ['nan', '1,nan,3,4,5,6,7'],
    ['garbage', 'ets Jun  8 2016'],
  ])('flags %s as bad', (_n, line) => {
    expect(parseLine(line, opts).kind).toBe('bad');
  });

  it('the json profile rejects CSV', () => {
    expect(parseLine(csv).kind).toBe('bad');
  });

  it('accepts scientific notation and CRLF', () => {
    expect(parseLine('5,1e-3,0,1,1500,0.5,0\r', opts).kind).toBe('telemetry');
  });
});
