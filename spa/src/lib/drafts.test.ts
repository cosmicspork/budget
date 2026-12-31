import { describe, expect, it } from 'bun:test';
import { afterSave, dirty, held, receive, receiveParts, reconcile } from './drafts';

describe('a form that is being edited', () => {
  it('can be typed into without moving what it started from', () => {
    const form = held({ name: 'a' });
    form.value.name = 'b';
    expect(form.base.name).toBe('a');
  });

  it('takes what the server has while nothing has been typed', () => {
    expect(receive(held('a'), 'b')).toEqual({ base: 'b', value: 'b', latest: null, gone: false });
  });

  it('keeps what was typed and notes that the server has moved on', () => {
    const form = { ...held('a'), value: 'typed' };
    expect(receive(form, 'b')).toEqual({ base: 'a', value: 'typed', latest: 'b', gone: false });
  });

  it('says nothing when the refetch brings back what the edit started from', () => {
    const form = { ...held('a'), value: 'typed' };
    expect(receive(form, 'a')).toEqual({ base: 'a', value: 'typed', latest: null, gone: false });
  });

  it('is settled when the server comes to hold what was typed', () => {
    const form = { ...held('a'), value: 'b' };
    expect(dirty(receive(form, 'b'))).toBe(false);
  });

  it('keeps the typed layout where the two mean the same', () => {
    const same = (a: string, b: string) => a.trim() === b.trim();
    expect(receive({ ...held('a'), value: ' b ' }, 'b', same).value).toBe(' b ');
  });
});

describe('after a save', () => {
  it('shows what the server made of it', () => {
    const form = receive({ ...held('old'), value: 'name ' }, 'name');
    expect(afterSave(form, 'name ', true)).toEqual(held('name'));
  });

  it('shows the stored value when saving changed nothing', () => {
    const form = receive({ ...held('name'), value: 'name ' }, 'name');
    expect(afterSave(form, 'name ', true)).toEqual(held('name'));
  });

  it('keeps what was typed since it was sent', () => {
    const form = receive({ ...held('old'), value: 'sent, then more' }, 'sent');
    expect(afterSave(form, 'sent', true)).toEqual({ base: 'sent', value: 'sent, then more', latest: null, gone: false });
  });

  it('takes what was sent for stored when the refetch failed', () => {
    const form = { ...held('old'), value: 'sent' };
    expect(afterSave(form, 'sent', false)).toEqual(held('sent'));
  });
});

describe('a list of forms', () => {
  const before = { '1': held('one'), '2': { ...held('two'), value: 'typed' } };

  it('adds what is new and drops what is gone and untouched', () => {
    expect(reconcile(before, [['2', 'two'], ['3', 'three']])).toEqual({
      '2': { base: 'two', value: 'typed', latest: null, gone: false }, '3': held('three'),
    });
  });

  it('keeps an edited one that was deleted elsewhere', () => {
    expect(reconcile(before, [])).toEqual({ '2': { base: 'two', value: 'typed', latest: null, gone: true } });
  });
});

describe('a form of parts that are saved separately', () => {
  type Pair = { a: string; b: string };
  const groups: (keyof Pair)[][] = [['a'], ['b']];

  it('takes what changed elsewhere in a part that was not typed in', () => {
    const form = { ...held({ a: '1', b: '2' }), value: { a: 'typed', b: '2' } };
    expect(receiveParts(form, { a: '1', b: 'theirs' }, groups)).toEqual(
      { base: { a: '1', b: 'theirs' }, value: { a: 'typed', b: 'theirs' }, latest: null, gone: false });
  });

  it('keeps a typed part that also changed elsewhere, and says so', () => {
    const form = { ...held({ a: '1', b: '2' }), value: { a: 'typed', b: '2' } };
    expect(receiveParts(form, { a: 'theirs', b: '2' }, groups)).toEqual(
      { base: { a: '1', b: '2' }, value: { a: 'typed', b: '2' }, latest: { a: 'theirs', b: '2' }, gone: false });
  });
});
