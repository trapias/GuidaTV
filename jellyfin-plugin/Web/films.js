export function tmdbLink(title, id) {
    const link = document.createElement('a');
    link.href = Number.isSafeInteger(id) && id > 0
        ? `https://www.themoviedb.org/movie/${id}`
        : `https://www.themoviedb.org/search/movie?query=${encodeURIComponent(title)}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'TMDB';
    link.addEventListener('click', event => {
        const shell = window.NativeShell;
        if (!window.ExpoAppInfo || typeof shell?.openUrl !== 'function') return;
        event.preventDefault();
        shell.openUrl(link.href, link.target);
    });
    return link;
}

function filmCard(film, id) {
    const item = document.createElement('li');
    item.className = 'gtv-film-card';
    const poster = document.createElement('span');
    poster.className = 'gtv-film-poster';
    poster.setAttribute('aria-hidden', 'true');
    const icon = document.createElement('span');
    icon.className = 'material-icons movie';
    poster.append(icon);
    if (/^https:\/\/image\.tmdb\.org\/t\/p\/w\d+\/[\w-]+\.(?:jpg|png)$/i.test(film.poster || '')) {
        const image = document.createElement('img');
        image.alt = '';
        image.loading = 'lazy';
        image.referrerPolicy = 'no-referrer';
        image.addEventListener('load', () => { icon.hidden = true; }, { once: true });
        image.addEventListener('error', () => image.remove(), { once: true });
        image.src = film.poster;
        poster.append(image);
    }
    const info = document.createElement('div');
    info.className = 'gtv-film-info';
    const title = document.createElement('strong');
    title.className = 'gtv-film-title';
    title.textContent = film.title;
    const meta = document.createElement('div');
    meta.className = 'gtv-film-meta';
    if (film.year) {
        const year = document.createElement('span');
        year.className = 'gtv-film-year';
        year.textContent = film.year;
        meta.append(year);
    }
    info.append(title, meta);
    const actions = document.createElement('div');
    actions.className = 'gtv-film-actions';
    const link = tmdbLink(film.title, id);
    link.className = 'gtv-film-button';
    link.setAttribute('aria-label', `TMDB: ${film.title}`);
    actions.append(link);
    item.append(poster, info, actions);
    return { item, meta, actions };
}

export function mountFilms(view, apiClient, { includeTimers = true } = {}) {
    const status = view.querySelector('[data-status]');
    const list = view.querySelector('[data-films]');
    const timerStatus = view.querySelector('[data-timer-status]');
    const timers = view.querySelector('[data-timers]');
    const results = view.querySelector('[data-results]');
    const resultsSection = view.querySelector('[data-results-section]');
    const searchForm = view.querySelector('[data-search]');
    const manualForm = view.querySelector('[data-manual]');
    const titleOnly = view.querySelector('[data-title-only]');
    const format = new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeStyle: 'short' });
    const date = value => format.format(new Date(value));
    const label = film => film.year ? `${film.title} (${film.year})` : film.title;
    const descriptions = {
        scheduled: 'Programmato', review: 'Da confermare',
        recording: 'In registrazione', waiting: 'In attesa del NAS'
    };

    async function showTimers() {
        timerStatus.textContent = 'Caricamento…';
        timers.replaceChildren();
        try {
            const result = await apiClient.getJSON(apiClient.getUrl('LiveTv/Timers', { isScheduled: true }));
            const upcoming = result.Items.filter(timer => timer.ServiceName === 'GuidaTV');
            timerStatus.textContent = upcoming.length ? '' : 'Nessuna registrazione programmata.';
            for (const timer of upcoming) {
                const item = document.createElement('li');
                item.textContent = [timer.Name, timer.ChannelName, date(timer.StartDate)].filter(Boolean).join(' · ');
                timers.append(item);
            }
        } catch {
            timerStatus.textContent = 'Impossibile caricare le registrazioni programmate.';
        }
    }

    async function showWishes(initialWishes) {
        const wishes = initialWishes ?? await apiClient.getJSON(apiClient.getUrl('GuidaTV/Wishes'));
        list.replaceChildren();
        for (const wish of wishes) {
            const { item, meta, actions } = filmCard(wish, wish.tmdbId);
            const state = document.createElement('span');
            state.className = 'gtv-film-state';
            state.dataset.state = wish.status;
            state.textContent = descriptions[wish.status] || 'In ricerca';
            meta.append(state);
            if (wish.start) {
                const airing = document.createElement('span');
                airing.className = 'gtv-film-airing';
                airing.textContent = [wish.channelName, date(wish.start)].filter(Boolean).join(' · ');
                meta.append(airing);
            }
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'gtv-film-button';
            remove.textContent = 'Rimuovi';
            remove.setAttribute('aria-label', `Rimuovi ${label(wish)}`);
            remove.addEventListener('click', () => change(remove, 'DELETE',
                `GuidaTV/Wishes/${encodeURIComponent(wish.id)}`, undefined, 'Film rimosso dalla lista.'));
            actions.append(remove);
            if (wish.candidates?.length) {
                const details = document.createElement('details');
                const summary = document.createElement('summary');
                summary.textContent = 'Passaggi trovati';
                const airings = document.createElement('ul');
                for (const candidate of wish.candidates) {
                    const airing = document.createElement('li');
                    airing.textContent = `${candidate.name} · ${date(candidate.s)}${candidate.conflict ? ' · In conflitto' : ''}`;
                    airings.append(airing);
                }
                details.append(summary, airings);
                item.append(details);
            }
            list.append(item);
        }
        return wishes.length;
    }

    async function change(button, method, path, body, success) {
        button.disabled = true;
        try {
            const options = { type: method, url: apiClient.getUrl(path) };
            if (body) {
                options.contentType = 'application/json';
                options.data = JSON.stringify({ ...body, TitleOnly: titleOnly.checked });
            }
            await apiClient.ajax(options);
            await Promise.all([showWishes(), includeTimers && showTimers()]);
            if (method === 'POST') titleOnly.checked = false;
            status.textContent = success;
            return true;
        } catch {
            status.textContent = 'Impossibile aggiornare la lista.';
            return false;
        } finally {
            button.disabled = false;
        }
    }

    searchForm.addEventListener('submit', async event => {
        event.preventDefault();
        const q = new FormData(searchForm).get('query').trim();
        if (!q) return;
        const button = event.submitter || searchForm.querySelector('button');
        button.disabled = true;
        results.replaceChildren();
        resultsSection.hidden = true;
        status.textContent = 'Ricerca in corso…';
        try {
            const found = await apiClient.getJSON(apiClient.getUrl('GuidaTV/Wishes/Search', { q }));
            status.textContent = found.results.length ? ''
                : found.enabled ? 'Nessun film trovato.' : 'TMDB va configurato in GuidaTV. Puoi aggiungere il titolo a mano.';
            for (const film of found.results) {
                const { item, actions } = filmCard(film, film.id);
                const add = document.createElement('button');
                add.type = 'button';
                add.className = 'gtv-film-button gtv-film-button--primary';
                add.textContent = 'Registra quando passa in TV';
                add.addEventListener('click', () => change(add, 'POST', 'GuidaTV/Wishes', { Tmdb: film.id }, 'Film aggiunto alla lista.'));
                actions.append(add);
                results.append(item);
            }
            resultsSection.hidden = !found.results.length;
        } catch {
            status.textContent = 'Ricerca TMDB non disponibile.';
        } finally {
            button.disabled = false;
        }
    });

    manualForm.addEventListener('submit', async event => {
        event.preventDefault();
        const values = new FormData(manualForm);
        const title = values.get('title').trim();
        if (!title) return;
        const year = values.get('year') ? Number(values.get('year')) : null;
        const button = event.submitter || manualForm.querySelector('button');
        if (await change(button, 'POST', 'GuidaTV/Wishes', { Title: title, Year: year }, 'Film aggiunto alla lista.')) {
            manualForm.reset();
        }
    });

    return async initialWishes => {
        status.textContent = 'Caricamento…';
        if (includeTimers) showTimers();
        try {
            status.textContent = await showWishes(initialWishes) ? '' : 'Nessun film in lista.';
        } catch {
            status.textContent = 'Impossibile caricare i film da registrare.';
        }
    };
}

export default function (view) {
    view.addEventListener('viewshow', () => {
        view.guidaTvRefresh ??= mountFilms(view, ApiClient);
        view.guidaTvRefresh();
    });
}
