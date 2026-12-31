// Spec S4: when the app-only switch is on, a website check-in by someone HR has not ticked is refused with use_app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorText } from '../js/dom.js';

test('UA-01 use_app tells the person to use the Android app, or to ask HR to allow the website (an iPhone has no app)', () => {
  const text = errorText({ code: 'use_app' });
  assert.match(text, /Android app/);
  assert.match(text, /ask HR to allow the website/i);
  assert.match(text, /no Android phone/);
  assert.notEqual(text, errorText({ code: 'nothing_like_this' }), 'not the generic message');
});
