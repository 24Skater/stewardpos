import { describe, it, expect } from 'vitest';
import { toGsm, gsmLength } from '../gsm';

describe('toGsm', () => {
  it('straightens quotes, dashes and the ellipsis', () => {
    expect(toGsm('‘a’ “b” – — …')).toBe('\'a\' "b" - - ...');
  });

  it('keeps accented letters GSM has and flattens the rest', () => {
    expect(toGsm('é è ñ ü ö ä Ñ Ü Ö Ä à ò ì ù Ç ø å æ ß')).toBe('é è ñ ü ö ä Ñ Ü Ö Ä à ò ì ù Ç ø å æ ß');
    expect(toGsm('á í ó ú ê À È Ì Ò Ù Š')).toBe('a i o u e A E I O U S');
  });

  it('turns exotic spaces into spaces and drops emoji', () => {
    expect(toGsm('10:30 PM a b')).toBe('10:30 PM a b');
    expect(toGsm('Hi \u{1F600}!')).toBe('Hi !');
  });

  it('accepts decomposed input', () => {
    expect(toGsm('é á')).toBe('é a');
  });
});

describe('gsmLength', () => {
  it('counts extended-table characters twice', () => {
    expect(gsmLength('a{b}[c]~\\|^€')).toBe(21);
  });
  it('counts plain text one each', () => {
    expect(gsmLength('Hello $5.00')).toBe(11);
  });
});
