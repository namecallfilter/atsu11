(async (book, port, rate) => {
    const send = message => port.postMessage(message);
    const origin = 'https://elevenreader.io';
    const id = book.match(/^https:\/\/elevenreader\.io\/reader\/library\/([\w:-]+)$/)?.[1];
    if (!id || location.origin !== origin) return send('unavailable');
    const path = () => location.pathname.replace(/\/$/, '').replace(/%3A/ig, ':');
    const inBook = () => path() === '/reader/library/' + id;

    function props(node) {
        return node[Object.keys(node).find(key => key.startsWith('__reactProps$'))];
    }
    function findPlayer(node) {
        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
            const reader = props(parent)?.children?.[1]?.props?.player;
            if (reader?.readId === id) return reader;
        }
    }

    const container = await new Promise(resolve => {
        let state;
        const observer = new MutationObserver(check);
        function check() {
            const login = /^\/reader\/(sign-in|sign-up|onboarding)$/.test(path());
            const next = login ? 'login' : 'loading';
            if (state !== next) send(state = next);
            if (login) return;
            const node = document.getElementById('preview-content-container');
            if (inBook() && (!node || findPlayer(node)?.playerState?.status === 'uninitialized')) {
                // Reader can start narrating the previous position before the preview loads.
                document.querySelector('button[aria-label="Rewind 15 seconds"] + button[aria-label="Pause"]')?.click();
                return;
            }
            observer.disconnect();
            resolve(inBook() ? node : null);
        }
        observer.observe(document.body, {subtree: true, childList: true, attributeFilter: ['aria-label']});
        check();
    });
    const preview = container && props(container)?.children?.props;
    if (preview?.read?.read_id !== id || typeof preview.onSeekToCharOffset !== 'function') return send('unavailable');
    const player = findPlayer(container)?.player;
    if (!player?.subscribe || !player.getCurrentCharOffset) return send('no-player');
    const sections = preview.htmlSections?.sections ?? [{html: preview.previewHtml}];
    if (!Array.isArray(sections) || !sections.length ||
        !sections.every(section => typeof section?.html === 'string') ||
        !sections.some(section => section.html)) return send('unavailable');
    // Reader splits a long chapter into several sections and titles only the first.
    const chapters = [];
    for (const section of sections) {
        if (!chapters.length || section.title != null) chapters.push([]);
        chapters.at(-1).push(section);
    }
    const markup = chapter => chapter.map(section => section.html).join('');

    const words = text => text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const key = text => words(text).join('');
    const span = /<span\b[^>]*?\bc="(\d+)"[^>]*>([^<]*)<\/span>/gi;
    const decoder = document.createElement('textarea');
    function decode(text) {
        if (!text.includes('&')) return text;
        decoder.innerHTML = text;
        return decoder.value;
    }

    // The editions space and punctuate differently ("done — instead" against "done—instead"), so only the
    // letters and digits of a text are compared. Returns whether the word had any.
    const lettered = /[\p{L}\p{N}]/u;
    function letters(word, each) {
        let any = false;
        for (let index = 0; index < word.length; index++) {
            for (const letter of word[index].normalize('NFKC').toLowerCase()) {
                if (!lettered.test(letter)) continue;
                each(letter, index);
                any = true;
            }
        }
        return any;
    }

    // Reader wraps every word in a span that carries its offset in the book.
    function readerText(html) {
        const at = [], start = [], symbols = [];
        let text = '';
        for (const [, c, raw] of html.matchAll(span)) {
            const word = decode(raw), offset = Number(c);
            const any = letters(word, (letter, index) => {
                text += letter;
                at.push(offset + index);
                start.push(offset);
            });
            if (any || !word.trim()) continue;
            symbols.push({at: offset, end: offset + word.length, before: text.length, key: word.trim().normalize('NFKC')});
        }
        return {text, at, start, symbols};
    }

    // Reader narrates the heading too. It isn't one of Atsu's paragraphs, so its words count as paragraph -1.
    function atsuText(title, paragraphs) {
        const list = [], owner = [];
        let text = '';
        [title ?? '', ...paragraphs].forEach((paragraph, at) => {
            for (const {0: word, index} of paragraph.matchAll(/\S+/g)) {
                const any = letters(word, letter => {
                    text += letter;
                    owner.push(list.length);
                });
                list.push({p: at - 1, s: index, e: index + word.length, symbol: any ? null : word.normalize('NFKC')});
            }
        });
        return {words: list, text, owner};
    }
    function letterOf(atsu, word) {
        const letter = atsu.owner.findIndex(owner => owner >= word);
        return letter < 0 ? atsu.text.length : letter;
    }

    // Pairs the letters of two differing stretches so that the fewest are changed, added or dropped. That pairs
    // a replaced word with its replacement.
    function bridge(ours, theirs, link) {
        const width = theirs.length + 1, costs = new Uint16Array((ours.length + 1) * width);
        const change = (i, j) => costs[(i - 1) * width + j - 1] + (ours[i - 1] === theirs[j - 1] ? 0 : 1);
        for (let i = 0; i <= ours.length; i++) {
            for (let j = 0; j <= theirs.length; j++) {
                costs[i * width + j] = i && j
                    ? Math.min(change(i, j), costs[(i - 1) * width + j] + 1, costs[i * width + j - 1] + 1) : i + j;
            }
        }
        let i = ours.length, j = theirs.length;
        while (i && j) {
            const cost = costs[i * width + j];
            if (cost === change(i, j)) link(--i, --j);
            else if (cost === costs[i * width + j - 1] + 1) j--;
            else i--;
        }
    }

    // Reader's offsets and Atsu's can't be compared: the editions differ by a few words and Reader counts
    // extra characters between paragraphs. Their letters are paired in order instead. At a difference, the
    // nearest place where the next dozen letters agree again is found, and the letters before it are bridged.
    function pair(chapter, atsu, first, reader) {
        const size = 12, reach = 400;
        const ours = atsu.text, theirs = reader.text;
        const runs = new Map();
        for (let j = 0; j + size <= theirs.length; j++) {
            const run = theirs.slice(j, j + size);
            if (!runs.has(run)) runs.set(run, []);
            runs.get(run).push(j);
        }
        const to = new Int32Array(theirs.length).fill(-1), from = new Int32Array(ours.length).fill(-1);
        const begin = letterOf(atsu, first);
        let i = begin, j = 0, paired = 0;
        const link = (i, j) => {
            from[i] = j;
            to[j] = i;
            if (ours[i] === theirs[j]) paired++;
        };
        while (i < ours.length && j < theirs.length) {
            if (ours[i] === theirs[j]) {
                link(i++, j++);
                continue;
            }
            let ahead = ours.length - i, behind = theirs.length - j, cost = Math.min(ahead + behind, reach + 1);
            for (let skip = 0; skip < cost && i + skip + size <= ours.length; skip++) {
                const found = runs.get(ours.slice(i + skip, i + skip + size))?.find(place => place >= j);
                if (found === undefined || skip + found - j >= cost) continue;
                cost = skip + found - j;
                ahead = skip;
                behind = found - j;
            }
            if (cost > reach) ahead = behind = 1;
            else bridge(ours.slice(i, i + ahead), theirs.slice(j, j + behind), (a, b) => link(i + a, j + b));
            i += ahead;
            j += behind;
        }
        if (paired * 2 < ours.length - begin) return null;

        // The places in Reader's text where the narrated word changes, and the word of Atsu's each one shows.
        // One after a dash inside a word of Reader's, such as "the" in "with—the", also has the place where it ends.
        const marks = [], shows = [], joined = [];
        const mark = (place, word, until) => {
            if (shows.at(-1) === word) return;
            marks.push(place);
            shows.push(word);
            joined.push(until);
        };
        let end = 0, symbol = 0, taken = first - 1;
        for (let j = 0; j <= theirs.length; j++) {
            // A word without letters, such as "[???]", is the one of Atsu's between the same neighbours.
            for (; symbol < reader.symbols.length && reader.symbols[symbol].before === j; symbol++) {
                let left = j - 1, right = j;
                while (left >= 0 && to[left] < 0) left--;
                while (right < theirs.length && to[right] < 0) right++;
                const stop = right < theirs.length ? atsu.owner[to[right]] : atsu.words.length;
                let word = Math.max(taken, left < 0 ? first - 1 : atsu.owner[to[left]]) + 1;
                while (word < stop && atsu.words[word].symbol !== reader.symbols[symbol].key) word++;
                if (word >= stop) continue;
                mark(reader.symbols[symbol].at, taken = word);
                end = reader.symbols[symbol].end;
            }
            if (j === theirs.length) break;
            // Extra letters go with the next paired one of their word.
            let next = j;
            while (to[next] < 0 && reader.start[next + 1] === reader.start[j]) next++;
            const word = to[next] < 0 ? -1 : atsu.owner[to[next]];
            const inside = j && reader.start[j] === reader.start[j - 1];
            let until;
            if (inside && reader.at[j] - reader.at[j - 1] > 1) {
                let last = j;
                while (reader.start[last + 1] === reader.start[j] && atsu.owner[to[last + 1]] === word) last++;
                until = reader.at[last] + 1;
            }
            mark(inside ? reader.at[j] : reader.start[j], word, until);
            if (word >= 0) end = reader.at[j] + 1;
        }
        return {id: chapter, atsu, first, reader, from, marks, shows, joined, end};
    }

    let turn = 0, chapter, spoken, offState, offPlace;
    function clear() {
        turn++;
        offState?.();
        clearInterval(offPlace);
        offState = offPlace = null;
    }
    window.addEventListener('pagehide', clear, {once: true});

    // Reader can spread the pause at the dash of "with—the" evenly over "—the", so "the" would light up while the
    // voice still pauses. Few words take more than 70 ms a letter, so the time "the" has beyond that is the pause.
    function pausing(from, until) {
        const timeline = player.ttsEngine?.narrationTimeline?.();
        return timeline?.alignmentSec < timeline?.alignmentSecAt?.(until) - (until - from) * 0.07;
    }

    function narrating(place) {
        if (!chapter || place == null) return;
        const {atsu, marks, shows, joined, end} = chapter;
        if (place >= end) {
            chapter = null;
            return send('end');
        }
        let low = 0, high = marks.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (marks[middle] <= place) low = middle + 1;
            else high = middle;
        }
        if (place < joined[low - 1] && pausing(marks[low - 1], joined[low - 1])) low--;
        const word = low ? shows[low - 1] : -1;
        if (word < 0 || word === spoken) return;
        spoken = word;
        const {p, s, e} = atsu.words[word];
        send(JSON.stringify({p, s, e}));
    }

    function listen() {
        let previous;
        const states = {playing: 'playing', paused: 'paused', loading: 'buffering',
            uninitialized: 'buffering', eof: 'ended', error: 'unavailable'};
        offState = player.subscribe(({status}) => {
            if (!inBook() || player.isDisposed) return clear();
            // At the end of its book Reader can stop without its place passing the last word.
            if (status === 'eof') narrating(Infinity);
            const next = states[status];
            if (next && previous !== next) send(previous = next);
        });
        // Reader only announces a change of its own words, and one of those can be several of Atsu's, so the
        // character it is speaking is read instead. That is only current while it plays.
        offPlace = setInterval(() => {
            if (!inBook() || player.isDisposed) return clear();
            if (player.getState().status === 'playing') narrating(player.getCurrentCharOffset());
        }, 50);
    }

    function speed(value) {
        if (!Number.isFinite(value)) return;
        rate = Math.max(0.7, Math.min(value, player.getState().maxReadingSpeed ?? 3));
        return player.setPlaybackRate(rate);
    }

    async function locate(request, atsu, first, token) {
        const title = key(request.title ?? '');
        const titled = title ? chapters.filter(([section]) => key(section.title ?? '') === title) : [];
        const found = titled.length === 1 && pair(request.id, atsu, 0, readerText(markup(titled[0])));
        if (found) return found;

        let pausing;
        const offPlaying = player.subscribe(({status}) => {
            if (status === 'playing') pausing = player.pause();
        });
        const passage = atsu.words.slice(first, first + 40).map(word => request.paragraphs[word.p].slice(word.s, word.e));
        const offset = await match(passage.join(' '), token);
        await pausing;
        offPlaying();
        if (typeof offset !== 'number') return offset;
        const mark = 'c="' + offset + '"';
        const html = markup(chapters.find(chapter => chapter.some(section => section.html.includes(mark))));
        const start = html.lastIndexOf('<span', html.indexOf(mark));
        const length = (atsu.words.length - first + 200) * 96;
        return pair(request.id, atsu, first, readerText(html.slice(start, start + length))) ?? 'manual';
    }

    async function start(request) {
        clear();
        const token = turn;
        const known = chapter?.id === request.id;
        const atsu = known ? chapter.atsu : atsuText(request.title, request.paragraphs);
        const first = atsu.words.findIndex(word =>
            word.p > request.paragraph || (word.p === request.paragraph && word.e > request.offset));
        if (first < 0) return send('end');
        if (!known || first < chapter.first) {
            chapter = null;
            const located = await locate(request, atsu, first, token);
            if (token !== turn) return;
            if (typeof located === 'string') return send(located);
            chapter = located;
        }
        let letter = letterOf(atsu, first);
        while (letter < atsu.text.length && chapter.from[letter] < 0) letter++;
        if (letter === atsu.text.length) return send('end');
        if (!inBook() || player.isDisposed) return send('no-player');
        const offset = chapter.reader.start[chapter.from[letter]];
        // Reader reads on into the next chapter by itself. A seek there would cut it off, or restart its audio.
        const reached = request.continued && ['playing', 'loading'].includes(player.getState().status)
            ? player.getCurrentCharOffset() : null;
        const running = reached != null && reached < chapter.end;
        if (!running) {
            await preview.onSeekToCharOffset(offset);
            await speed(rate);
        }
        if (token !== turn) return;
        send('matched');
        spoken = -1;
        narrating(running ? reached : offset);
        listen();
    }

    async function receive({data}) {
        try {
            if (!inBook() || player.isDisposed) return send('no-player');
            const command = JSON.parse(data);
            if (command.paragraphs) return await start(command);
            const {status} = player.getState();
            if (command.action === 'pause') await player.pause();
            if (command.action === 'resume' && (status === 'paused' || status === 'eof')) await player.togglePlayPause();
            if (command.action === 'speed') await speed(command.rate);
        } catch {
            clear();
            send('unavailable');
        }
    }
    port.onmessage = receive;

    // Finds a passage anywhere in the book, for books whose chapter titles don't match Atsu's.
    async function match(passage, token) {
        const tokens = words(passage).slice(0, 24);
        if (tokens.length < 4) return 'manual';

        const limit = Math.floor(tokens.length / 4);
        const anchors = [...new Set(tokens)].sort((a, b) => b.length - a.length).slice(0, limit + 1);
        const hit = new RegExp(anchors.join('|'), 'giu');
        let score = limit + 1, offset = null, tied = false;

        function align(html) {
            const cost = tokens.map((_, i) => i + 1);
            const start = new Array(tokens.length);
            for (const [, c, text] of html.matchAll(span)) {
                for (const word of words(decode(text))) {
                    let previous = 0, first = Number(c);
                    for (let i = 0; i < tokens.length; i++) {
                        const insertion = cost[i] + 1;
                        const deletion = i === 0 ? 1 : cost[i - 1] + 1;
                        const match = previous + (word === tokens[i] ? 0 : 1);
                        previous = cost[i];
                        const old = start[i];
                        cost[i] = Math.min(match, insertion, deletion);
                        if (cost[i] === match) start[i] = first;
                        else if (cost[i] === deletion) start[i] = start[i - 1];
                        first = old ?? Number(c);
                    }
                    const distance = cost[tokens.length - 1], candidate = start[tokens.length - 1];
                    if (distance < score) {
                        score = distance;
                        offset = candidate;
                        tied = false;
                    } else if (distance === score && offset !== candidate) {
                        tied = true;
                    }
                }
            }
        }

        // Reader virtualizes chapters. Opening its Find UI parses the entire book a second time.
        const radius = 2048;
        let frame = performance.now();
        for (const chapter of chapters) {
            const html = markup(chapter);
            let covered = 0;
            for (const {index} of html.matchAll(hit)) {
                if (index < covered) continue;
                covered = index + radius;
                align(html.slice(Math.max(0, index - radius), covered + radius));
                if (score === 0 && tied) return 'manual';
                if (performance.now() - frame > 30) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                    if (!inBook() || token !== turn) return 'unavailable';
                    frame = performance.now();
                }
            }
        }
        if (offset === null || tied) return 'manual';
        if (!inBook() || preview.read.read_id !== id) return 'unavailable';
        return offset;
    }
})
