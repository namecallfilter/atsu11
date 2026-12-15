(function (chapter, paragraph, start, end, follow) {
    var svg = 'http://www.w3.org/2000/svg';
    var root = document.documentElement;
    var style = document.getElementById('atsu11-style');
    var marks = document.getElementById('atsu11-marks');
    // The heading is narrated as paragraph -1.
    var p = chapter && document.querySelector('section[data-ch="' + CSS.escape(chapter) + '"] ' +
        (paragraph < 0 ? 'h1' : '[id="p' + paragraph + '"]'));
    if (!p) {
        if (!marks) return;
        marks.watch.disconnect();
        window.scrollBy = marks.scrollBy;
        removeEventListener('touchmove', marks.release);
        marks.remove();
        style.remove();
        return;
    }
    if (!marks) {
        style = document.createElement('style');
        style.id = 'atsu11-style';
        // The marks below replace Atsu's own highlight, which can only be drawn as square blocks.
        style.textContent = '::highlight(tts){background-color:transparent}' +
            '#atsu11-marks{position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;z-index:-1;' +
            'pointer-events:none}' +
            '#atsu11-marks path{fill:color-mix(in srgb,var(--primary,#6750a4) 12%,transparent)}' +
            '#atsu11-marks rect{fill:color-mix(in srgb,var(--primary,#6750a4) 38%,transparent)}';
        document.head.appendChild(style);
        marks = document.createElementNS(svg, 'svg');
        marks.id = 'atsu11-marks';
        marks.appendChild(document.createElementNS(svg, 'path'));
        marks.appendChild(document.createElementNS(svg, 'rect')).setAttribute('rx', 5);
        // The page lays out again when the font or the screen changes while narration is paused.
        marks.watch = new ResizeObserver(function () { marks.place(); });
        marks.watch.observe(root);
        // Every smooth scroll the browser is asked for restarts the one before it, which stutters at a word
        // a time. One glide chases the narrated line instead, and ends where the page can't move further.
        marks.glide = function (time) {
            var left = marks.isConnected && marks.goal !== null ? marks.goal - scrollY : 0, from = scrollY;
            var step = left * (1 - Math.exp((marks.since - time) / 80));
            if (Math.abs(step) < 0.4) step = Math.abs(left) < 0.4 ? 0 : left < 0 ? -0.4 : 0.4;
            marks.scrollBy.call(window, 0, step);
            marks.since = time;
            marks.gliding = scrollY === from ? 0 : requestAnimationFrame(marks.glide);
        };
        // Atsu also asks for a smooth scroll to the narrated word, once it is 40px off the middle and when
        // "Back to playback" is tapped. Running beside the glide it fights it, so the glide takes its place.
        marks.scrollBy = scrollBy;
        window.scrollBy = function (to) {
            if (to && to.behavior === 'smooth') marks.chase();
            else marks.scrollBy.apply(window, arguments);
        };
        marks.release = function () { marks.goal = null; };
        addEventListener('touchmove', marks.release, {passive: true});
        document.body.appendChild(marks);
    }
    marks.style.setProperty('--primary', getComputedStyle(p).getPropertyValue('--primary'));

    var text = document.createRange(), word = document.createRange(), comments = p.querySelector('.pc');
    text.selectNodeContents(p);
    if (comments) text.setEndBefore(comments);
    var walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT), at = 0, found = 0, node;
    while (found < 2 && (node = walker.nextNode()) && !node.parentElement.closest('.pc')) {
        if (!found && start < at + node.length) {
            word.setStart(node, start - at);
            found = 1;
        }
        if (found && end <= at + node.length) {
            word.setEnd(node, end - at);
            found = 2;
        }
        at += node.length;
    }

    // Like ElevenReader, the paragraph's shape follows the end of each line of text.
    marks.place = function () {
        var origin = root.getBoundingClientRect(), blocks = [], line, d = '';
        Array.prototype.forEach.call(text.getClientRects(), function (box) {
            var middle = line && (line.top + line.bottom) / 2;
            if (!box.width) return;
            if (line && box.top < middle && box.bottom > middle) {
                line.left = Math.min(line.left, box.left);
                line.right = Math.max(line.right, box.right);
                return;
            }
            // A line above the one before it starts the next column of a paged chapter.
            if (!line || box.top < line.top) blocks.push([]);
            line = {left: box.left, right: box.right, top: box.top, bottom: box.bottom};
            blocks[blocks.length - 1].push(line);
        });
        var leading = (parseFloat(getComputedStyle(p).lineHeight) - (line ? line.bottom - line.top : 0)) / 2;
        var above = leading > 2 ? leading : 4;
        blocks.forEach(function (block) {
            var right = [], left = [];
            block.forEach(function (line, i) {
                var top = (i ? (block[i - 1].bottom + line.top) / 2 : line.top - above) - origin.top;
                var bottom = (block[i + 1] ? (line.bottom + block[i + 1].top) / 2 : line.bottom + above) - origin.top;
                right.push([line.right + 8 - origin.left, top], [line.right + 8 - origin.left, bottom]);
                left.unshift([line.left - 8 - origin.left, bottom], [line.left - 8 - origin.left, top]);
            });
            var points = right.concat(left);
            points.forEach(function (corner, i) {
                var from = points[(i || points.length) - 1], to = points[(i + 1) % points.length];
                var before = Math.hypot(from[0] - corner[0], from[1] - corner[1]);
                var after = Math.hypot(to[0] - corner[0], to[1] - corner[1]);
                var radius = Math.min(10, before / 2, after / 2);
                var toward = function (point, length) {
                    return length ? [corner[0] + (point[0] - corner[0]) * radius / length,
                        corner[1] + (point[1] - corner[1]) * radius / length] : corner;
                };
                d += (i ? 'L' : 'M') + toward(from, before) + 'Q' + corner + ' ' + toward(to, after);
            });
            d += 'Z';
        });
        marks.firstChild.setAttribute('d', d);

        var boxes = word.getClientRects(), box = boxes[0], pill = marks.lastChild;
        var right = box ? box.right : 0;
        for (var i = 1; i < boxes.length && boxes[i].top < box.bottom; i++) right = Math.max(right, boxes[i].right);
        pill.setAttribute('x', box ? box.left - 3 - origin.left : 0);
        pill.setAttribute('y', box ? box.top - 2 - origin.top : 0);
        pill.setAttribute('width', box ? right - box.left + 6 : 0);
        pill.setAttribute('height', box ? box.height + 4 : 0);
    };
    marks.place();

    // Atsu only scrolls once the narration is 40px off the middle; ElevenReader moves with every line.
    marks.chase = function () {
        var spot = word.getClientRects()[0];
        if (!spot) return;
        marks.goal = scrollY + (spot.top + spot.bottom - innerHeight) / 2;
        if (marks.gliding) return;
        // A frame's time can be earlier than the clock read when the frame was asked for.
        marks.gliding = requestAnimationFrame(function (time) {
            marks.since = time;
            marks.glide(time);
        });
    };
    if (follow) marks.chase();
})
