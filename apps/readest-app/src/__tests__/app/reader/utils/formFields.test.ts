import { describe, expect, it } from 'vitest';

import {
  fieldValue,
  formFieldsOf,
  formValues,
  setFieldValue,
  withFormValue,
  type FormField,
} from '@/app/reader/utils/formFields';
import type { BookNote } from '@/types/book';

const section = (html: string) => {
  const doc = document.implementation.createHTMLDocument();
  doc.body.innerHTML = html;
  return doc;
};

const field = (doc: Document, selector: string) => doc.querySelector(selector) as FormField;

describe('formFieldsOf', () => {
  it('finds the fields a reader fills in and skips buttons, files and secrets', () => {
    const doc = section(`
      <textarea id="t"></textarea>
      <input id="text">
      <input id="date" type="date">
      <input id="cb" type="checkbox">
      <input id="r" type="radio" name="g">
      <select id="s"><option>a</option></select>
      <input type="password">
      <input type="hidden" value="x">
      <input type="file">
      <input type="button" value="b">
      <input type="submit">
      <input type="reset">
      <input type="image">
      <button>b</button>
    `);
    expect(formFieldsOf(doc).map((f) => f.id)).toEqual(['t', 'text', 'date', 'cb', 'r', 's']);
  });
});

describe('fieldValue and setFieldValue', () => {
  it('round-trips text in a textarea and a text input', () => {
    const doc = section('<textarea></textarea><input>');
    for (const el of formFieldsOf(doc)) {
      setFieldValue(el, 'line one\nline two');
      expect(fieldValue(el)).toBe(
        el.localName === 'input' ? 'line oneline two' : 'line one\nline two',
      );
    }
  });

  it('round-trips a checkbox, and restores it unticked over a ticked default', () => {
    const doc = section('<input type="checkbox" checked>');
    const box = formFieldsOf(doc)[0]!;
    expect(fieldValue(box)).toBe('checked');
    setFieldValue(box, '');
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(fieldValue(box)).toBe('');
    setFieldValue(box, 'checked');
    expect((box as HTMLInputElement).checked).toBe(true);
  });

  it('restores a radio group whatever order its fields are set in', () => {
    const doc = section(
      '<input type="radio" name="g" value="a" checked><input type="radio" name="g" value="b">',
    );
    const [a, b] = formFieldsOf(doc) as HTMLInputElement[];
    setFieldValue(b!, 'checked');
    setFieldValue(a!, '');
    expect([a!.checked, b!.checked]).toEqual([false, true]);
    setFieldValue(a!, 'checked');
    setFieldValue(b!, '');
    expect([a!.checked, b!.checked]).toEqual([true, false]);
  });

  it('round-trips a single and a multiple select', () => {
    const doc = section(`
      <select id="one"><option value="">Pick</option><option value="a">A</option><option value="b">B</option></select>
      <select id="many" multiple><option value="a">A</option><option value="b">B</option><option value="c">C</option></select>
    `);
    const one = field(doc, '#one');
    setFieldValue(one, 'b');
    expect(fieldValue(one)).toBe('b');
    setFieldValue(one, '');
    expect(fieldValue(one)).toBe('');

    const many = field(doc, '#many') as HTMLSelectElement;
    setFieldValue(many, 'a\nc');
    expect(Array.from(many.selectedOptions, (o) => o.value)).toEqual(['a', 'c']);
    expect(fieldValue(many)).toBe('a\nc');
  });
});

describe('withFormValue', () => {
  const cfi = 'epubcfi(/6/18!/4/2/8,/3,/4)';
  const highlight: BookNote = {
    id: 'n1',
    type: 'annotation',
    cfi: 'epubcfi(/6/18!/4/2/2,/1:0,/1:5)',
    note: '',
    createdAt: 1,
    updatedAt: 1,
  };

  it('keeps the answer as a form note at the field, beside the other notes', () => {
    const notes = withFormValue([highlight], cfi, 'Saturn V', 100);
    expect(notes[0]).toBe(highlight);
    expect(notes[1]).toMatchObject({
      type: 'form',
      cfi,
      note: 'Saturn V',
      createdAt: 100,
      updatedAt: 100,
    });
  });

  // Two devices answering the same field write the same note, not two.
  it('names the note after the field, so every device updates the same one', () => {
    const first = withFormValue([], cfi, 'a', 100)[0]!;
    const second = withFormValue([], cfi, 'b', 200)[0]!;
    expect(second.id).toBe(first.id);
    expect(withFormValue([], 'epubcfi(/6/18!/4/2/10,/3,/4)', 'a', 100)[0]!.id).not.toBe(first.id);
  });

  it('replaces the earlier answer and keeps when it was first given', () => {
    const notes = withFormValue(withFormValue([highlight], cfi, 'a', 100), cfi, 'b', 200);
    expect(notes).toHaveLength(2);
    expect(notes[1]).toMatchObject({ note: 'b', createdAt: 100, updatedAt: 200 });
  });

  it('leaves the notes as they are when the answer did not change', () => {
    const notes = withFormValue([highlight], cfi, 'a', 100);
    expect(withFormValue(notes, cfi, 'a', 200)).toBe(notes);
  });

  it('keeps an emptied answer, so a cleared field stays cleared', () => {
    const notes = withFormValue(withFormValue([], cfi, 'a', 100), cfi, '', 200);
    expect(formValues(notes).get(cfi)).toBe('');
  });
});

describe('formValues', () => {
  it('maps each field to its answer and ignores other and deleted notes', () => {
    const answered = withFormValue([], 'epubcfi(/6/2!/4/2,/1,/2)', 'yes', 1);
    const deleted = { ...withFormValue([], 'epubcfi(/6/2!/4/4,/1,/2)', 'no', 1)[0]!, deletedAt: 2 };
    const highlight = { ...answered[0]!, id: 'h', type: 'annotation' as const, cfi: 'x' };
    const values = formValues([...answered, deleted, highlight]);
    expect([...values]).toEqual([['epubcfi(/6/2!/4/2,/1,/2)', 'yes']]);
  });
});
