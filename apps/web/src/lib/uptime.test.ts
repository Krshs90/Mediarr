import { describe, expect, it } from 'vitest';
import { formatUptime } from './uptime';

describe('formatUptime', () => {
  it('shows <1m below one minute', () => {
    expect(formatUptime(0)).toBe('<1m');
    expect(formatUptime(42)).toBe('<1m');
    expect(formatUptime(59)).toBe('<1m');
  });

  it('shows minutes up to one hour', () => {
    expect(formatUptime(60)).toBe('1m');
    expect(formatUptime(300)).toBe('5m');
    expect(formatUptime(3599)).toBe('59m');
  });

  it('shows hours and minutes up to one day', () => {
    expect(formatUptime(3600)).toBe('1h 0m');
    expect(formatUptime(7500)).toBe('2h 5m');
    expect(formatUptime(86399)).toBe('23h 59m');
  });

  it('shows days, hours, and minutes from one day onward', () => {
    expect(formatUptime(86400)).toBe('1d 0h 0m');
    expect(formatUptime(273840)).toBe('3d 4h 4m');
  });

  it('clamps negative values to <1m', () => {
    expect(formatUptime(-10)).toBe('<1m');
  });
});
