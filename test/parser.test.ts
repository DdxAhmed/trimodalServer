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

  it('defaults lock/rsn to 0 (recorded files drop them)', () => {
    const p = parseLine('{"time_ms":1,"acc_x":0,"acc_y":0,"acc_z":9.8,"mic":1,"amps":1,"rpm":1,"temp":1}');
    expect(p.kind).toBe('telemetry');
    if (p.kind === 'telemetry') expect([p.sample.lock, p.sample.rsn]).toEqual([0, 0]);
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
