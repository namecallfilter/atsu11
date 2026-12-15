(port => {
    const books = new Set();
    let lastIndex = -1;
    let page = '';
    const observer = new MutationObserver(scan);
    function scan() {
        const path = location.pathname.replace(/\/$/, '');
        if (/^\/reader\/(sign-in|sign-up|onboarding)$/.test(path)) {
            if (page !== path) port.postMessage('login');
            page = path;
            return;
        }
        if (path !== '/reader/library') return;
        if (page !== path) port.postMessage('loading');
        page = path;
        const rows = document.querySelectorAll('ul > li[data-index]');
        if (!rows.length) {
            if (document.body.innerText.includes('Add something to your library')) {
                port.postMessage('[]');
                observer.disconnect();
            }
            return;
        }

        // Library rows are virtualized. Their click handlers hold the read, not a link.
        const additions = [];
        let loaded = false;
        for (const row of rows) {
            const props = Object.keys(row).find(key => key.startsWith('__reactProps$'));
            const read = row[props]?.children?.props?.children?.props?.read;
            if (!read) continue;
            loaded = true;
            if (read.from_user_import && read.creation_status === 'finished' && !books.has(read.read_id)) {
                books.add(read.read_id);
                additions.push([read.read_id, read.title || 'Untitled']);
            }
        }
        if (!loaded) return;
        if (additions.length || lastIndex < 0) port.postMessage(JSON.stringify(additions));
        const last = rows[rows.length - 1];
        if (+last.dataset.index > lastIndex) {
            lastIndex = +last.dataset.index;
            last.scrollIntoView({block: 'end'});
        }
    }
    observer.observe(document.body, {subtree: true, childList: true});
    window.addEventListener('pagehide', () => observer.disconnect(), {once: true});
    scan();
})
