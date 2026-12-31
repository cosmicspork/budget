import { describe, expect, it } from 'bun:test';
import { inboxKey } from './keys';

const on = (key: string, tagName = 'BODY', held: object = {}) => inboxKey({ key, target: { tagName }, ...held });

describe('inboxKey', () => {
  it('maps 1 to 9 and then 0 to the ten categories', () => {
    expect(on('1')).toEqual({ action: 'category', index: 0 });
    expect(on('3')).toEqual({ action: 'category', index: 2 });
    expect(on('0')).toEqual({ action: 'category', index: 9 });
  });

  it('maps the other keys, whatever the case', () => {
    expect(on('ArrowDown')).toEqual({ action: 'next' });
    expect(on('ArrowUp')).toEqual({ action: 'prev' });
    expect(on('o')).toEqual({ action: 'oneOff' });
    expect(on('O')).toEqual({ action: 'oneOff' });
    expect(on('Enter')).toEqual({ action: 'confirm' });
    expect(on('s')).toEqual({ action: 'skip' });
    expect(on('y')).toEqual({ action: 'yes' });
    expect(on('n')).toEqual({ action: 'no' });
    expect(on('x')).toBeNull();
    expect(on('Tab')).toBeNull();
  });

  it('does nothing while typing', () => {
    for (const tag of ['INPUT', 'SELECT', 'TEXTAREA']) {
      expect(on('3', tag)).toBeNull();
      expect(on('Enter', tag)).toBeNull();
    }
  });

  it('does nothing while a modifier is held', () => {
    for (const held of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) expect(on('s', 'BODY', { [held]: true })).toBeNull();
  });
});
