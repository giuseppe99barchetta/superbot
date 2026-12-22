/** On for 400 ms after a button's target changed under the finger: the button shows disabled, so a second tap doesn't hit the new one. */
export class Hold {
  on = $state(false);
  #timer?: ReturnType<typeof setTimeout>;
  start() { this.on = true; clearTimeout(this.#timer); this.#timer = setTimeout(() => (this.on = false), 400); }
}
