import { mountFilms } from './ConfigurationPage?name=guidatvfilmsjs&v=1.1.3';

const mounted = new WeakSet();
const channels = new WeakMap();
let queued = false;
let template;
const normalizeId = id => (id || '').replaceAll('-', '').toLowerCase();

function findCurrentList() {
    const [route, query] = location.hash.split('?');
    if (route !== '#/list') return null;
    const id = normalizeId(new URLSearchParams(query).get('parentId'));
    if (!/^[a-f0-9]{32}$/.test(id)) return null;
    return Array.from(document.querySelectorAll('.itemsContainer[data-parentid]'))
        .find(node => normalizeId(node.dataset.parentid) === id && !node.closest('[data-role="page"]')?.classList.contains('hide'));
}

function wishlistChannel(apiClient, userId) {
    const cached = channels.get(apiClient);
    if (cached?.userId === userId) return cached.result;
    const result = apiClient.getJSON(apiClient.getUrl('Channels', { userId })).then(data =>
        normalizeId(data.Items.find(channel => channel.Name === 'Film da registrare')?.Id));
    channels.set(apiClient, { userId, result });
    result.catch(() => channels.delete(apiClient));
    return result;
}

function readTemplate() {
    template ??= fetch(new URL('ConfigurationPage?name=guidatvfilms', import.meta.url)).then(async response => {
        if (!response.ok) throw new Error('Modello Film da registrare non disponibile');
        const page = new DOMParser().parseFromString(await response.text(), 'text/html');
        const content = page.querySelector('.content-primary');
        if (!content) throw new Error('Modello Film da registrare non valido');
        return content;
    });
    return template;
}

async function enhance() {
    const container = findCurrentList();
    const apiClient = window.ApiClient;
    const userId = apiClient?.getCurrentUserId();
    if (!container || !userId || mounted.has(container)) return;
    mounted.add(container);

    try {
        if (normalizeId(container.dataset.parentid) !== await wishlistChannel(apiClient, userId)) return;
        const [wishes, content] = await Promise.all([
            apiClient.getJSON(apiClient.getUrl('GuidaTV/Wishes')),
            readTemplate()
        ]);
        if (container !== findCurrentList()) {
            mounted.delete(container);
            return;
        }

        const panel = document.createElement('section');
        panel.setAttribute('aria-label', 'Film da registrare');
        panel.dataset.guidaTvFilms = '';
        for (const child of content.children) panel.append(document.importNode(child, true));
        panel.querySelector('[data-scheduled]').hidden = true;
        panel.querySelector('[data-films-heading]').hidden = true;
        const refresh = mountFilms(panel, apiClient, { includeTimers: false });
        const toolbar = container.parentElement.querySelector('.itemsViewSettingsContainer');
        container.before(panel);
        container.classList.add('hide');
        toolbar?.classList.add('hide');
        if (container.nextElementSibling?.querySelector('.paging')) container.nextElementSibling.classList.add('hide');
        await refresh(wishes);
        container.closest('[data-role="page"]')?.addEventListener('viewshow', () => refresh());
    } catch {
        // La raccolta originale resta consultabile anche senza il permesso di gestire le registrazioni.
    }
}

function schedule() {
    if (queued || (!location.hash.startsWith('#/list?') && !document.querySelector('.recordingDialog'))) return;
    queued = true;
    requestAnimationFrame(() => {
        queued = false;
        enhance();
        addDialogTmdb();
    });
}

function addDialogTmdb() {
    for (const dialog of document.querySelectorAll('.recordingDialog')) {
        const title = dialog.querySelector('.recordingDialog-itemName')?.textContent.trim();
        const genres = dialog.querySelector('.itemGenres')?.textContent || '';
        const fields = dialog.querySelector('.recordingFields');
        if (!title || !fields || !genres.split('/').some(genre => /^(?:film(?: tv)?|movie)$/i.test(genre.trim())) ||
            dialog.querySelector('[data-guida-tv-tmdb]')) continue;

        const link = document.createElement('a');
        link.className = 'button-link';
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.dataset.guidaTvTmdb = '';
        link.textContent = 'TMDB';
        link.href = `https://www.themoviedb.org/search/movie?query=${encodeURIComponent(title)}`;
        fields.before(link);
        const apiClient = window.ApiClient;
        if (apiClient) {
            const info = dialog.querySelector('.itemMiscInfoPrimary')?.textContent || '';
            const year = /\b(?:18|19|20|21)\d{2}\b/.exec(info)?.[0];
            apiClient.getJSON(apiClient.getUrl('GuidaTV/Wishes/Match', { title, ...(year && { year }) }))
                .then(({ url }) => {
                    if (/^https:\/\/www\.themoviedb\.org\/movie\/\d+$/.test(url || '')) link.href = url;
                }).catch(() => {});
        }
    }
}

window.addEventListener('hashchange', schedule);
document.addEventListener('viewshow', schedule, true);
new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
schedule();
