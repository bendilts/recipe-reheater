// Live status line, Claude Code style: a silly microwave-themed verb up
// front ("Nuking…") with the real status — "<label> — <detail> (12s)" — in
// smaller gray text beside it. Re-rendered every second so long model calls
// visibly make progress; the silly word swaps for a new random one every few
// seconds, animated character-by-character like someone retyping it.
// The clock is anchored to the start of the run, not to individual
// phases. One instance per scan session — it emits { fun, detail } through a
// callback and never touches the DOM, so a background tab's scan keeps its
// status line current without painting anything.

const FUN_STATUSES = [
  'Nuking…',
  'Zapping…',
  'Reheating…',
  'Rewarming…',
  'Defrosting…',
  'Thawing…',
  'De-icing…',
  'Rotating…',
  'Turntabling…',
  'Carousel-calibrating…',
  'Plate-spinning…',
  'Beeping…',
  'Dinging…',
  'Humming…',
  'Whirring…',
  'Radiating…',
  'Irradiating…',
  'Magnetroning…',
  'Waveguiding…',
  'Resonating…',
  '2.4-gigahertzing…',
  'Molecule-jiggling…',
  'Water-agitating…',
  'Superheating…',
  'Steaming…',
  'Steam-venting…',
  'Bubbling…',
  'Sizzling…',
  'Splattering…',
  'Sauce-splattering…',
  'Scorching…',
  'Blistering…',
  'Crisping…',
  'Sogging…',
  'Rubberizing…',
  'Wilting…',
  'Melting…',
  'Softening…',
  'Warming…',
  'Overheating…',
  'Unevenly-heating…',
  'Edge-burning…',
  'Lava-centering…',
  'Cold-spotting…',
  'Hot-pocketing…',
  'Popcorning…',
  'Kernel-popping…',
  'Burrito-flipping…',
  'Pizza-reviving…',
  'Noodle-loosening…',
  'Leftover-liberating…',
  'Fridge-raiding…',
  'Tupperware-burping…',
  'Mystery-container-opening…',
  'Cling-wrapping…',
  'Paper-toweling…',
  'Lid-cracking…',
  'Mug-wrangling…',
  'Spark-avoiding…',
  'Foil-regretting…',
  'Fork-detecting…',
  'Wattage-guessing…',
  'Power-leveling…',
  '+30-seconding…',
  'Button-mashing…',
  'Door-slamming…',
  'Stirring-halfway…',
  'Letting-stand…',
  'Resting-one-minute…',
  'Percolating…',
  'Simmering…',
  'Gurgling…',
  'Wafting…',
  'Sniff-testing…',
  'Blowing-on-it…',
  'Tongue-scalding…',
  'Second-dinnering…',
  'Midnight-snacking…',
  'Al-dente-ruining…',
  'Freezer-burning…',
  'Condensating…',
  'Fogging-the-window…',
];

// How long one silly word stays up before swapping, in ms.
const WORD_LIFE_MIN = 2500;
const WORD_LIFE_MAX = 5000;
// The swap is animated like typing: backspace the old word, type the new
// one, this many ms per character.
const CHAR_TICK = 25;
// Throb (used by the panel): the fun word holds steady orange for a random
// while, then makes one quick pulse to red and back.
export const THROB_HOLD_MIN = 3000;
export const THROB_HOLD_MAX = 5000;
export const THROB_PULSE = 1000;

export class Progress {
  constructor(onStatus) {
    this.onStatus = onStatus;
    this.label = '';
    this.detail = '';
    this.origin = 0;
    this.timer = null;
    this.word = ''; // the word we're animating toward
    this.shown = ''; // the portion currently on screen
    this.wordExpires = 0;
    this.animTimer = null;
  }

  begin(label) {
    this.label = label;
    this.detail = '';
    if (!this.origin) this.origin = Date.now();
    clearInterval(this.timer);
    this.timer = setInterval(() => this.render(), 1000);
    this.render();
  }

  note(detail) {
    this.detail = detail;
    this.render();
  }

  end() {
    clearInterval(this.timer);
    this.timer = null;
    clearInterval(this.animTimer);
    this.animTimer = null;
    this.origin = 0;
    this.word = '';
    this.shown = '';
    this.wordExpires = 0;
  }

  pickWord() {
    let next = this.word;
    while (next === this.word) {
      next = FUN_STATUSES[Math.floor(Math.random() * FUN_STATUSES.length)];
    }
    this.word = next;
    this.wordExpires =
      Date.now() + WORD_LIFE_MIN + Math.random() * (WORD_LIFE_MAX - WORD_LIFE_MIN);
    clearInterval(this.animTimer);
    this.animTimer = setInterval(() => this.stepAnim(), CHAR_TICK);
  }

  // One animation frame: backspace until what's shown is a prefix of the
  // target word, then type toward it. Retargeting mid-animation just works —
  // we delete back to the common prefix and type from there.
  stepAnim() {
    if (this.shown === this.word) {
      clearInterval(this.animTimer);
      this.animTimer = null;
      return;
    }
    if (this.word.startsWith(this.shown)) {
      this.shown = this.word.slice(0, this.shown.length + 1);
    } else {
      this.shown = this.shown.slice(0, -1);
    }
    this.emitStatus();
  }

  render() {
    if (Date.now() >= this.wordExpires) this.pickWord();
    this.emitStatus();
  }

  emitStatus() {
    const secs = Math.round((Date.now() - this.origin) / 1000);
    this.onStatus({
      fun: this.shown,
      detail: `${this.label}${this.detail ? ` — ${this.detail}` : ''} (${secs}s)`,
    });
  }
}
