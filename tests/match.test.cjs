const { JSDOM } = require('jsdom');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const library = readFileSync('resources/library.js', 'utf8');
const player = readFileSync('resources/elevenreader.js', 'utf8');
const book = 'https://elevenreader.io/reader/library/u:test123';
function openPage(markup, url = book) {
  return new JSDOM(markup, { runScripts: 'outside-only', pretendToBeVisual: true, url }).window;
}
test('login returns to a list of distinct, finished user uploads, including later rows', async () => {
  const w = openPage('<ul></ul>', 'https://elevenreader.io/reader/sign-up');
  const list = w.document.querySelector('ul');
  const messages = [];
  w.eval(library)({postMessage: data => messages.push(data)});
  assert.deepEqual(messages, ['login']);
  w.history.replaceState(null, '', '/reader/library');
  function add(id, uploaded = true, status = 'finished') {
    const row = w.document.createElement('li');
    row.dataset.index = String(list.children.length);
    row.scrollIntoView = () => {};
    const read = {read_id: id, title: 'Book', from_user_import: uploaded, creation_status: status};
    row.__reactProps$test = {children: {props: {children: {props: {read}}}}};
    list.append(row);
  }
  add('catalog', false);
  add('u:failed', true, 'failed');
  add('u:first');
  await Promise.resolve();
  add('u:first');
  add('u:second');
  await Promise.resolve();
  assert.deepEqual(messages.slice(0, 2), ['login', 'loading']);
  assert.deepEqual(messages.slice(2).map(JSON.parse).flat(), [['u:first', 'Book'], ['u:second', 'Book']]);
  w.dispatchEvent(new w.Event('pagehide'));
  add('u:stale');
  await Promise.resolve();
  assert.equal(messages.length, 4);
  w.close();
});

const sentence = 'words only make sense after midnight. The old clock in the hall struck twice.';
function markup(text, base = 0) {
  return Array.from(text.matchAll(/\S+/g), token =>
    '<span c="' + (base + token.index) + '">' + token[0] + '</span>'
  ).join(' ');
}
// Reader counts 22 characters between paragraphs.
function chapterMarkup(title, paragraphs, base = 0) {
  let html = '<div data-name="' + title + '"><h2>' + markup(title, base) + '</h2>';
  let offset = base + title.length + 22;
  for (const paragraph of paragraphs) {
    html += '<p>' + markup(paragraph, offset) + '</p>';
    offset += paragraph.length + 22;
  }
  return {title, html: html + '</div>', startCharOffset: base, endCharOffset: offset};
}
function wordAt(paragraphs, p, word, nth = 0) {
  let s = -1;
  for (let i = 0; i <= nth; i++) s = paragraphs[p].indexOf(word, s + 1);
  return JSON.stringify({p, s, e: s + word.length});
}

function readerPlayer() {
  const states = new Set(), ticks = new Set();
  const state = {status: 'playing', playbackRate: 1, chapterStart: 200, chapterEnd: 1200};
  function change(status) {
    state.status = status;
    for (const update of states) update(state);
  }
  return {
    states, ticks, change,
    subscribe(update) {
      states.add(update);
      update(state);
      return () => states.delete(update);
    },
    word(word, charOffset) {
      state.chapterPosition = charOffset;
      if (state.status !== 'playing') change('playing');
      for (const tick of ticks) tick();
    },
    getState: () => state,
    getCurrentCharOffset: () => state.chapterPosition,
    setPlaybackRate: rate => { state.playbackRate = rate; },
    pause: () => change('paused'),
    togglePlayPause: () => change(state.status === 'playing' ? 'paused' : 'playing'),
  };
}

async function match(text, {
  paragraphs = [sentence], title = 'Chapter 1', paragraph = 0, offset = 0,
  url = book, loading = false, props = {}, reader = readerPlayer(), rate, after,
} = {}) {
  const w = openPage('', url);
  w.setInterval = tick => reader.ticks.add(tick) && tick;
  w.clearInterval = tick => reader?.ticks.delete(tick);
  const sought = [], messages = [];
  const container = w.document.createElement('div');
  container.id = 'preview-content-container';
  const current = {
    read: {read_id: 'u:test123'},
    onSeekToCharOffset(offset) {
      sought.push(offset);
      reader.change('loading');
    },
    previewHtml: markup(text),
    ...props,
  };
  container.__reactProps$test = { children: { props: current } };
  w.document.body.__reactProps$test = {
    children: [null, {props: {player: {readId: 'u:test123', player: reader}}}],
  };
  const login = url.includes('/reader/sign-') || url.endsWith('/onboarding');
  function render() {
    if (login) w.history.replaceState({}, '', book);
    w.document.body.append(container);
  }
  if (loading || login) w.setTimeout(render, 0);
  else render();
  try {
    const port = {postMessage: value => messages.push(value)};
    await w.eval(player)(book, port, rate);
    const send = command => port.onmessage({data: JSON.stringify(command)});
    const play = (request = {}) => send({id: 'ch1', title, paragraphs, paragraph, offset, ...request});
    if (port.onmessage) await play();
    await after?.({ reader, w, messages, send, play });
    return { sought, messages };
  } finally {
    w.close();
  }
}

for (const [label, text] of [
  ['exact', sentence],
  [
    'different quotes and case',
    '“WORDS only make sense after midnight!” The old clock in the hall struck twice.',
  ],
  ['substitution', 'words mostly make sense after midnight. The old clock in the hall struck twice.'],
  ['inserted word', 'words only make perfect sense after midnight. The old clock in the hall struck twice.'],
  ['missing word', 'words make sense after midnight. The old clock in the hall struck twice.'],
]) {
  test(label + ' finds the intended starting word, even when the hit is later', async () => {
    const result = await match('Earlier in the day. Some ' + text);
    assert.deepEqual(result.sought, [25], JSON.stringify(result));
  });
}
test('duplicate passage requires manual selection', async () => {
  const result = await match(sentence + ' Then ' + sentence);
  assert.deepEqual(result.sought, []);
  assert.equal(result.messages.at(-1), 'manual');
});
test('a play request waits for the book to render', async () => {
  assert.deepEqual((await match(sentence, { loading: true })).sought, [0]);
});
test('Reader percent-encodes the colon in an uploaded book URL', async () => {
  const url = book.replace('u:', 'u%3A') + '?view=text';
  assert.deepEqual((await match(sentence, { url })).sought, [0]);
});
test('three edits spread across a sentence still align to the first word', async () => {
  const result = await match(
    'Her little cat walked as rapidly as possible down the road and into the barn.',
    { paragraphs: ['Her small cat walked as quickly as possible down the tracks and into the barn.'] },
  );
  assert.deepEqual(result.sought, [0]);
});
test('wrong edition with a short shared phrase never moves playback', async () => {
  const result = await match('Some words only make sense after their context has been explained in detail.');
  assert.deepEqual(result.sought, []);
});
test('the correct chapter can be unmounted and have a nonzero book offset', async () => {
  const sections = [
    {html: markup('Not the right sentence.')},
    {html: markup('a different sentence '.repeat(2000)) + markup(sentence, 50000)},
  ];
  const result = await match('', { props: { htmlSections: { sections } } });
  assert.deepEqual(result, {
    sought: [50000],
    messages: ['loading', 'matched', wordAt([sentence], 0, 'words'), 'buffering'],
  });
});

test('a missing leading word uses the first surviving span in the chapter', async () => {
  const sections = [{html: markup(sentence.slice(6), 82891)}];
  const result = await match('', { props: { htmlSections: { sections } } });
  assert.deepEqual(result.sought, [82891]);
});

test('identical passages in separate sections are ambiguous', async () => {
  const sections = [0, 5000].map(offset => ({html: markup(sentence, offset)}));
  const result = await match('', { props: { htmlSections: { sections } } });
  assert.deepEqual(result.sought, []);
  assert.equal(result.messages.at(-1), 'manual');
});

test('a very short passage in an untitled book does not start playback', async () => {
  const result = await match(sentence, { paragraphs: ['two words'] });
  assert.deepEqual(result.sought, []);
  assert.equal(result.messages.at(-1), 'manual');
});

test('other origins, books, stale player contents and changed UI never seek', async () => {
  for (const options of [
    {url: book.replace('elevenreader.io', 'elevenreader.io.invalid')},
    {url: book + 'other'},
    {props: {read: {read_id: 'u:other'}}},
    {props: {previewHtml: ''}},
    {props: {htmlSections: {sections: [null]}}},
    {props: {onSeekToCharOffset: null}},
    {props: {onSeekToCharOffset: () => { throw Error('Player unavailable'); }}},
  ]) {
    const result = await match(sentence, options);
    assert.deepEqual(result.sought, []);
    assert.equal(result.messages.at(-1), 'unavailable');
  }
});

test('sign-in, sign-up and onboarding return to the linked reader', async () => {
  for (const page of ['sign-in', 'sign-up', 'onboarding']) {
    const result = await match(sentence, {url: 'https://elevenreader.io/reader/' + page});
    assert.deepEqual(result, {
      sought: [0],
      messages: ['login', 'loading', 'matched', wordAt([sentence], 0, 'words'), 'buffering'],
    });
  }
});

test('an absent player has a diagnostic distinct from an unmatched passage', async () => {
  const result = await match(sentence, { reader: null });
  assert.deepEqual(result, { sought: [], messages: ['loading', 'no-player'] });
});

test('automatic playback from a previous position pauses even when the match fails', async () => {
  const reader = readerPlayer();
  const result = await match('An entirely different edition.', {reader});
  assert.equal(result.messages.at(-1), 'manual');
  assert.equal(reader.getState().status, 'paused');
  assert.equal(reader.states.size, 0);
});

test('live word updates, transport state and speed limits', async () => {
  const result = await match(sentence, {
    rate: 1.15,
    async after({reader, send}) {
      assert.equal(reader.getState().playbackRate, 1.15);
      reader.change('playing');
      reader.change('playing');
      reader.word('words ', 0);
      reader.word('only ', 6);
      reader.word('only ', 6);
      await send({action: 'pause'});
      await send({action: 'resume'});
      await send({action: 'resume'});
      reader.getState().maxReadingSpeed = 1.5;
      await send({action: 'speed', rate: 2});
      assert.equal(reader.getState().playbackRate, 1.5);
      reader.change('eof');
    },
  });
  assert.deepEqual(result.sought, [0]);
  assert.deepEqual(result.messages, [
    'loading', 'matched', wordAt([sentence], 0, 'words'), 'buffering', 'playing',
    wordAt([sentence], 0, 'only'), 'paused', 'playing', 'end', 'ended',
  ]);
});

test('a passage in another chapter replaces both subscriptions and pagehide releases them', async () => {
  const second = 'In the morning the earth was cold and damp with melting frost.';
  const result = await match(sentence + ' ' + second, {
    async after({reader, play, w}) {
      await play({id: 'ch2', paragraphs: [second]});
      assert.equal(reader.states.size, 1);
      assert.equal(reader.ticks.size, 1);
      w.dispatchEvent(new w.Event('pagehide'));
      assert.equal(reader.states.size, 0);
      assert.equal(reader.ticks.size, 0);
    },
  });
  assert.deepEqual(result.sought, [0, sentence.length + 1]);
});

const chapter = [
  'She looked at the sword in her hand for a long while.',
  'Was it... tenderness?',
  'It was. The blade was warm, and it was hers, and it was the first thing that had ever been made for her alone.',
  'Chapter 2060 was over; 2061 would begin with the forge going cold.',
];
function titled(extra = {}) {
  const before = chapterMarkup('Chapter 6: The Forge', chapter);
  const sections = [before, chapterMarkup('Chapter 7: The Blessing', chapter, before.endCharOffset + 20)];
  return {sections, options: {title: 'Chapter 7: The Blessing', paragraphs: chapter,
    props: {htmlSections: {sections}}, ...extra}};
}
function offsetOf(section, word, nth = 0) {
  const found = [...section.html.matchAll(/c="(\d+)">([^<]*)</g)].filter(([, , text]) => text === word);
  return Number(found[nth][1]);
}

test('a chapter is found by its title even when its opening repeats elsewhere', async () => {
  const {sections, options} = titled();
  const result = await match('', options);
  assert.deepEqual(result.sought, [offsetOf(sections[1], 'She')]);
  assert.equal(result.messages[1], 'matched');
});

test('words follow the narration across paragraph gaps, short sentences and spoken forms', async () => {
  const {sections, options} = titled({
    async after({reader}) {
      reader.change('playing');
      reader.word('while. ', offsetOf(sections[1], 'while.'));
      reader.word('Was ', offsetOf(sections[1], 'Was'));
      reader.word('tenderness? ', offsetOf(sections[1], 'tenderness?'));
      reader.word('It ', offsetOf(sections[1], 'It'));
      reader.word('twenty sixty ', offsetOf(sections[1], '2060'));
    },
  });
  const result = await match('', options);
  assert.deepEqual(result.messages.slice(2), [
    wordAt(chapter, 0, 'She'), 'buffering', 'playing', wordAt(chapter, 0, 'while.'),
    wordAt(chapter, 1, 'Was'), wordAt(chapter, 1, 'tenderness?'), wordAt(chapter, 2, 'It'),
    wordAt(chapter, 3, '2060'),
  ]);
});

test('words one edition joins around a dash are still followed one by one', async () => {
  const atsu = ['In the end he had done — instead, he invented it. Then one—two passed.'];
  const section = chapterMarkup('Chapter 7', ['In the end he had done—instead, he invented it. Then one — two passed.']);
  const result = await match('', {
    title: 'Chapter 7', paragraphs: atsu, props: {htmlSections: {sections: [section]}},
    async after({reader}) {
      const joined = offsetOf(section, 'done—instead,');
      reader.word('done ', joined);
      reader.word('— ', joined + 4);
      reader.word('instead ', joined + 5);
      reader.word('he ', offsetOf(section, 'he', 1));
      reader.word('one ', offsetOf(section, 'one'));
      reader.word('— ', offsetOf(section, '—'));
      reader.word('two ', offsetOf(section, 'two'));
      reader.word('passed ', offsetOf(section, 'passed.'));
    },
  });
  assert.deepEqual(result.messages.slice(-5), [
    wordAt(atsu, 0, 'done'), wordAt(atsu, 0, 'instead,'), wordAt(atsu, 0, 'he', 2), wordAt(atsu, 0, 'one—two'),
    wordAt(atsu, 0, 'passed.'),
  ]);
});

for (const [label, theirs, ours, dash, letter, narration] of [
  ['the word after a dash waits out the pause Reader spreads over it',
    'with—the', 'with — the', 0.2, 0.2, [[1.25, 'with'], [1.5, 'with'], [1.7, 'the']]],
  ['a contraction after a dash waits out the pause spread over all of it',
    'with—don’t', 'with — don’t', 0.2, 0.2, [[1.25, 'with'], [1.7, 'with'], [2, 'don’t']]],
  ['the word after a dash is followed at once when Reader keeps the pause on the dash',
    'with—the', 'with — the', 0.8, 0.04, [[1.81, 'the']]],
  ['a word Reader joins to the one before it without a dash is followed at once',
    'anyone', 'any one', 0, 0.1, [[1.05, 'one']]],
]) {
  test(label, async () => {
    const text = words => [`It was hard to deal ${words} whom she needed to defeat.`];
    const atsu = text(ours), section = chapterMarkup('Chapter 7', text(theirs));
    const [before, after] = [ours.split(' ')[0], ours.split(' ').at(-1)];
    const start = offsetOf(section, theirs), from = start + theirs.indexOf(after);
    const reader = readerPlayer();
    const timeline = {alignmentSecAt: offset => 1 + dash + (offset - from) * letter};
    reader.ttsEngine = {narrationTimeline: () => timeline};
    await match('', {
      title: 'Chapter 7', paragraphs: atsu, reader, props: {htmlSections: {sections: [section]}},
      async after({messages}) {
        reader.word(before, start);
        for (const [now, word] of narration) {
          timeline.alignmentSec = now;
          reader.word(after, from + Math.floor((now - 1 - dash) / letter));
          assert.equal(messages.at(-1), wordAt(atsu, 0, word));
        }
      },
    });
  });
}

test('a word without letters is followed when both editions have it', async () => {
  const text = ['The rune said [???] and then ❖ nothing more. Was it [???] again?'];
  const section = chapterMarkup('Chapter 7', ['The rune said [???] and then nothing more. Was it [???] again?']);
  const result = await match('', {
    title: 'Chapter 7', paragraphs: text, props: {htmlSections: {sections: [section]}},
    async after({reader}) {
      reader.word('said ', offsetOf(section, 'said'));
      reader.word('', offsetOf(section, '[???]'));
      reader.word('and ', offsetOf(section, 'and'));
      reader.word('nothing ', offsetOf(section, 'nothing'));
      reader.word('', offsetOf(section, '[???]', 1));
    },
  });
  assert.deepEqual(result.messages.slice(-5), [
    wordAt(text, 0, 'said'), wordAt(text, 0, '[???]'), wordAt(text, 0, 'and'), wordAt(text, 0, 'nothing'),
    wordAt(text, 0, '[???]', 1),
  ]);
});

test('a sentence only one edition has does not derail the words after it', async () => {
  const edited = [chapter[0], chapter[1], 'A translator added this line to one edition only.', chapter[2], chapter[3]];
  const section = chapterMarkup('Chapter 7: The Blessing', edited);
  const result = await match('', {
    title: 'Chapter 7: The Blessing', paragraphs: chapter, props: {htmlSections: {sections: [section]}},
    async after({reader}) {
      reader.word('translator ', offsetOf(section, 'translator'));
      reader.word('blade ', offsetOf(section, 'blade'));
    },
  });
  assert.deepEqual(result.messages.slice(-1), [wordAt(chapter, 2, 'blade')]);
});

test('a word one edition replaced, repeated or misspelled still moves the highlight', async () => {
  const atsu = ['It almost seemed as if...', 'As if the key to the Transcendent was literally willing it into existence.'];
  const section = chapterMarkup('Chapter 7',
    ['It almost seemed seemed as if…', 'That the key to the Transvendent was literally willing it into existence.']);
  const result = await match('', {
    title: 'Chapter 7', paragraphs: atsu, props: {htmlSections: {sections: [section]}},
    async after({reader}) {
      reader.word('seemed ', offsetOf(section, 'seemed'));
      reader.word('seemed ', offsetOf(section, 'seemed', 1));
      reader.word('as ', offsetOf(section, 'as'));
      reader.word('if ', offsetOf(section, 'if…'));
      reader.word('That ', offsetOf(section, 'That'));
      reader.word('key ', offsetOf(section, 'key'));
      reader.word('Transvendent ', offsetOf(section, 'Transvendent'));
    },
  });
  assert.deepEqual(result.messages.slice(-6), [
    wordAt(atsu, 0, 'seemed'), wordAt(atsu, 0, 'as'), wordAt(atsu, 0, 'if...'), wordAt(atsu, 1, 'As'),
    wordAt(atsu, 1, 'key'), wordAt(atsu, 1, 'Transcendent'),
  ]);
});

for (const [label, title] of [['its title', 'Chapter 7: The Blessing'], ['its text', 'Vol. 2 Ch. 7']]) {
  test('a chapter Reader split into several sections is found by ' + label + ' and followed across them', async () => {
    const {sections, options} = titled({
      title, paragraph: 1,
      async after({reader}) {
        reader.word('cold. ', offsetOf(whole, 'cold.'));
      },
    });
    const [before, whole] = sections;
    before.html = markup('Nothing here is like the chapter after it.');
    sections.splice(1, 1, ...whole.html.split(/(?=<p>)/).map((html, part) => ({html, title: part ? null : whole.title})));
    const result = await match('', options);
    assert.deepEqual(result.sought, [offsetOf(whole, 'Was')]);
    assert.equal(result.messages.at(-1), wordAt(chapter, 3, 'cold.'));
  });
}

test('playing from a later spot in the same chapter seeks without searching again', async () => {
  const {sections, options} = titled({
    async after({play, reader}) {
      sections[1].html = '';
      await play({paragraph: 2, offset: chapter[2].indexOf('blade') + 2});
      reader.word('blade ', offsetOf(original, 'blade'));
    },
  });
  const original = {...sections[1]};
  const result = await match('', options);
  assert.deepEqual(result.sought, [offsetOf(original, 'She'), offsetOf(original, 'blade')]);
  assert.equal(result.messages.at(-3), wordAt(chapter, 2, 'blade'));
});

test('the chapter ends once narration passes its last word', async () => {
  const {sections, options} = titled({
    paragraph: 3,
    async after({reader}) {
      reader.word('cold. ', offsetOf(sections[1], 'cold.'));
      reader.word('Chapter ', sections[1].endCharOffset);
      reader.word('8 ', sections[1].endCharOffset + 8);
      reader.change('paused');
    },
  });
  const result = await match('', options);
  assert.deepEqual(result.messages.slice(-3), [wordAt(chapter, 3, 'cold.'), 'end', 'paused']);
});

test('the last chapter of the book ends when Reader stops on its last word', async () => {
  const {sections, options} = titled({
    paragraph: 3,
    async after({reader}) {
      reader.word('cold. ', offsetOf(sections[1], 'cold.'));
      reader.change('eof');
    },
  });
  const result = await match('', options);
  assert.deepEqual(result.messages.slice(-3), [wordAt(chapter, 3, 'cold.'), 'end', 'ended']);
});

test('narration that runs on into the next chapter is followed without a seek, heading included', async () => {
  const {sections, options} = titled({
    title: 'Chapter 6: The Forge', paragraph: 3,
    async after({reader, play}) {
      reader.change('playing');
      reader.word('Chapter ', offsetOf(sections[1], 'Chapter'));
      await play({id: 'ch2', title: 'Chapter 7: The Blessing', paragraph: 0, continued: true});
      reader.word('Blessing ', offsetOf(sections[1], 'Blessing'));
      reader.word('She ', offsetOf(sections[1], 'She'));
    },
  });
  const result = await match('', options);
  assert.deepEqual(result.sought, [offsetOf(sections[0], 'Chapter', 1)]);
  assert.deepEqual(result.messages.slice(-6), [
    'end', 'matched', JSON.stringify({p: -1, s: 0, e: 7}), 'playing', JSON.stringify({p: -1, s: 15, e: 23}),
    wordAt(chapter, 0, 'She'),
  ]);
});

test('the next chapter is sought when narration stopped before reaching it', async () => {
  const {sections, options} = titled({
    title: 'Chapter 6: The Forge', paragraph: 3,
    async after({reader, play}) {
      reader.word('Chapter ', offsetOf(sections[1], 'Chapter'));
      reader.change('paused');
      await play({id: 'ch2', title: 'Chapter 7: The Blessing', paragraph: 0, continued: true});
    },
  });
  const result = await match('', options);
  assert.deepEqual(result.sought, [offsetOf(sections[0], 'Chapter', 1), offsetOf(sections[1], 'She')]);
});

test('a position after the last word of the chapter ends it straight away', async () => {
  const {options} = titled({paragraph: 3, offset: chapter[3].length});
  const result = await match('', options);
  assert.deepEqual(result, {sought: [], messages: ['loading', 'end']});
});
