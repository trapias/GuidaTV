# Guida TV

Le app che mostrano la guida TV non mancano, iPhone compreso. Alcune permettono di aprire le app ufficiali delle emittenti per guardare un programma in streaming. Nessuna, che io sappia, permette di registrarlo. Così ho costruito GuidaTV, una guida TV dei canali italiani che gira a casa mia e salva le registrazioni sul NAS. In pratica, un PVR (personal video recorder) fatto in casa.

Puoi accedere a GuidaTV dalla rete locale o tramite Tailscale.

[Installazione Docker](#installazione-rapida-con-docker) · [Configurazione NAS](#abilitare-le-registrazioni-sul-nas) · [Uso della guida](#usare-la-guida) · [Registrazioni](#registrazioni) · [Schermate](#schermate) · [English overview](#english-overview)

[![Sostieni Guida TV su Buy Me a Coffee](https://bmc-cdn.nyc3.digitaloceanspaces.com/BMC-button-images/custom_images/orange_img.png)](https://www.buymeacoffee.com/trapias)

## Installazione rapida con Docker

**La guida si avvia con Docker Compose.** Con Git e Docker già installati, esegui questi comandi. Il NAS serve solo se vuoi registrare.

```sh
git clone https://github.com/trapias/GuidaTV.git
cd GuidaTV
test -e .env || cp .env.example .env
docker compose up -d --build
```

Apri **[http://127.0.0.1:8085](http://127.0.0.1:8085)** sul computer che esegue Docker. Al primo avvio, attendi qualche minuto mentre vengono scaricati i palinsesti.

Per aprire la guida **da un altro dispositivo**, imposta `GUIDATV_BIND=` nel file `.env` per ascoltare su tutte le interfacce, oppure specifica l’indirizzo di una singola interfaccia. Applica la modifica con `docker compose up -d --no-deps web` e apri `http://IP_DEL_SERVER:8085`. Puoi cambiare porta con `GUIDATV_PORT`. Su iPhone puoi usare **Aggiungi alla schermata Home**.

GuidaTV non richiede un login, quindi limita l’accesso a una rete fidata e usa Tailscale fuori casa. [Guida rapida di Tailscale](https://tailscale.com/docs/how-to/quickstart)

Per aggiornare un’installazione esistente, dalla cartella del progetto esegui `git pull` e poi `docker compose up -d --build`. Il file `.env` e il volume dati restano disponibili.

### Abilitare le registrazioni sul NAS

1. Nel file `.env` imposta `GUIDATV_SMB_SHARE=//nas.local/TV` con l’indirizzo della tua condivisione SMB.
2. Crea la cartella con `mkdir -p ~/.config/guidatv`. Salva queste due righe in `~/.config/guidatv/smb.credentials`, usando le credenziali del NAS.

   ```ini
   username=nome_utente
   password=la_tua_password
   ```

   Proteggi il file con `chmod 600 ~/.config/guidatv/smb.credentials` e assicurati che l’utente del container possa leggerlo. L’account SMB deve poter leggere, creare, rinominare ed eliminare file nella condivisione.
3. Applica la configurazione con `docker compose up -d --no-deps web`. Apri **Impostazioni → Verifica configurazione → Prova scrittura sul NAS**. La pagina indica anche quali canali puoi registrare, lo spazio locale disponibile e lo stato del palinsesto e del player web.
4. Apri la scheda di un programma su un canale registrabile e premi **Registra**.

Se Docker non risolve il nome del NAS, imposta `GUIDATV_SMB_IP` al suo IP sulla rete locale. Puoi indicare una cartella diversa per le credenziali con `GUIDATV_SMB_DIR`.

## Usare la guida

### Adesso, Griglia e canali visibili

**Adesso** mostra i programmi in onda. **Griglia** mostra il palinsesto del giorno selezionato. I filtri **Cinema**, **Serie TV** e **News** trovano i programmi del tipo scelto sui canali visibili, in base ai metadati disponibili.

Apri **Canali** e scegli cosa mostrare in entrambe le viste. Puoi togliere la spunta a un’intera emittente, ad esempio **Sky**, o cercare e selezionare un singolo canale. **Nascondi canali senza LCN** deseleziona in blocco quelli a cui la guida non assegna un numero del digitale terrestre. Puoi riattivarli uno per uno. Premi **Salva** per applicare la scelta in questo browser.

### Visione in diretta

La playlist inclusa contiene dirette ufficiali di Mediaset, TV2000 e Warner Bros. Discovery. Per Cielo (canale 26), GuidaTV richiede al player di Sky un indirizzo aggiornato a ogni apertura. Per Rai, La7, La7 Cinema, TV8 e Sky TG24, il pulsante apre l’app o il sito ufficiale. I flussi degli editori possono avere limiti geografici o oscuramenti durante alcuni programmi.

In **Impostazioni** scegli come aprire gli stream diretti su questo dispositivo. Puoi scaricare una playlist **.m3u** da aprire con VLC, usare uno **schema URL** come `vlc://{url}` o **copiare l’indirizzo**.

### Aggiornare i palinsesti

I palinsesti si aggiornano all’avvio e alle 04:00 e 14:00, ora italiana. Puoi usare **Aggiorna guida** in **Impostazioni** o **Registrazioni**. La barra di avanzamento mostra quante richieste di palinsesto sono state elaborate.

### Eventi Prime Video

**Adesso** mostra le dirette di Prime Video o il prossimo evento. **Griglia** mostra gli eventi del giorno selezionato in una riga Prime Video. Entrambe le viste li includono in **Tutti** e **Sport**. Seleziona il filtro **Prime Video** accanto a **Tutti** per consultare l’intero calendario degli eventi inclusi con Prime pubblicati nella pagina Sport italiana.

Su iPhone e iPad, **Apri nell’app** usa il collegamento di Prime Video all’evento. **Apri sul web** porta alla pagina ufficiale. L’accesso con il tuo account Amazon avviene su Prime Video. Per gli eventi futuri, **Aggiungi al calendario** scarica un file `.ics` con l’orario d’inizio e un promemoria cinque minuti prima.

Per nascondere gli eventi e il relativo filtro, apri **Canali**, togli la spunta **Prime Video** in alto e premi **Salva**. La scelta si applica ad **Adesso** e **Griglia** per quel browser.

## Registrazioni

### Prenotare un programma, una serie o un orario

- **Registra** dalla scheda del programma per scegliere i margini prima e dopo la trasmissione. Per cambiare una prenotazione in coda usa **Modifica**.
- **Registra la serie** per prenotare le prossime trasmissioni con lo stesso titolo sullo stesso canale agli aggiornamenti della guida. Se sono disponibili stagione ed episodio, GuidaTV li usa per riconoscere le repliche. Puoi scegliere **Salta puntata** o fermare le nuove prenotazioni da **Serie seguite**.
- **Registra per orario** da **Registrazioni** per scegliere canale, inizio e fine direttamente. La durata massima è 24 ore.

In **Impostazioni → Profili margini** puoi salvare nel browser i tuoi margini per **Film** e **Sport in diretta**. I valori predefiniti del server sono 2 minuti prima e 10 dopo, anche per le prenotazioni automatiche delle serie. Puoi cambiarli in `.env` con `RECORDINGS_BEFORE_MIN` e `RECORDINGS_AFTER_MIN` (da 0 a 60 minuti).

Il limite predefinito è di 2 catture simultanee. Puoi impostarlo da 1 a 8 con `RECORDINGS_MAX_CONCURRENT`. Quando una prenotazione o un’estensione supererebbe il limite, GuidaTV mostra le sovrapposizioni e chiede conferma. Se una cattura è in attesa, parte quando si libera un posto e il programma è ancora in onda. Applica le modifiche a `.env` con `docker compose up -d --no-deps web`.

### Film da registrare quando passano in TV

In **Registrazioni → Film da registrare → Aggiungi un film**, cerca il titolo su TMDB e scegli la versione dall’anno e dalla locandina. Per la ricerca integrata configura `TMDB_API_KEY` in `.env`. Puoi anche inserire il titolo e, se lo conosci, l’anno a mano. Premi **Registra quando passa in TV**. La lista è salvata sul server, che controlla i canali registrabili quando aggiorna la guida anche con l’app chiusa.

GuidaTV confronta il titolo e gli eventuali titoli alternativi italiani. Riconosce anche un articolo iniziale omesso dal palinsesto. Prenota automaticamente quando la guida conferma l’anno o la regia. Se l’identità resta incerta, trovi la messa in onda in **Da confermare** con gli orari e la descrizione disponibile. Per un titolo che conosci bene puoi spuntare **Registra anche se coincide solo il titolo esatto** quando lo aggiungi.

Il pulsante **TMDB** apre la scheda del film sia dai risultati della ricerca sia dalla lista. Per un titolo inserito a mano, il pulsante compare quando GuidaTV trova una corrispondenza.

GuidaTV sceglie la prima messa in onda utilizzabile senza superare il limite delle registrazioni simultanee. Una replica può essere prenotata se la cattura precedente fallisce o resta parziale. Dopo il salvataggio completo sul NAS, il film esce da **Film da registrare** e trovi il file in **Registrazioni → Salvate**. Usa **Salta passaggio** sulla singola prenotazione per aspettarne un’altra. **Rimuovi** dalla lista ferma la ricerca e lascia in coda le prenotazioni già create.

### Notifiche Telegram

Il contatore **Registrazioni** segnala anche i film e i cambi di orario da confermare. Con Telegram puoi ricevere questi avvisi con l’app chiusa. Quando una registrazione arriva sul NAS, il messaggio indica il nome del file, la qualità video rilevata e se la cattura è parziale.

In `.env` imposta `GUIDATV_TELEGRAM_BOT_TOKEN` con il token completo del bot e `GUIDATV_TELEGRAM_CHAT_ID` con l’ID della chat di destinazione. Per un topic di gruppo puoi aggiungere `GUIDATV_TELEGRAM_THREAD_ID`. Per pubblicare in un canale serve il permesso di pubblicazione. Puoi condividere il bot con Hermes se GuidaTV usa soltanto le notifiche in uscita.

Per confermare da Telegram, aggiungi `GUIDATV_TELEGRAM_REPLY_USER_ID` con l’ID numerico dell’utente autorizzato. In una chat privata coincide con l’ID della chat. Usa una chat privata o un gruppo con ID numerico e riserva la ricezione degli aggiornamenti del bot a GuidaTV. Puoi toccare i pulsanti del messaggio oppure usare **Rispondi** e scrivere **sì** o **no**. Per un film, **no** salta quel passaggio e continua a cercare le repliche. Per un cambio di orario, **no** scarta la proposta e mantiene la prenotazione attuale.

Applica con `docker compose up -d --no-deps web` e controlla lo stato in **Impostazioni → Verifica configurazione**. [Documentazione Telegram Bot API](https://core.telegram.org/bots/api#getupdates)

### Gestire la coda e i cambi di orario

In **Registrazioni** puoi cercare per titolo o canale anche oltre le prime dieci voci di ogni sezione. Le sezioni **In corso**, **Programmate** e **Salvate** si possono richiudere. Le registrazioni fallite restano in **Da verificare** finché le rimuovi.

- Quando un aggiornamento della guida trova un nuovo orario univoco entro tre ore e fuori dalla finestra di cattura, GuidaTV sposta la prenotazione futura se può conservare i margini senza superare il limite di catture. Imposta `RECORDINGS_AUTO_GUIDE=0` per scegliere sempre tu.
- Da **Registrazioni** puoi esaminare gli orari proposti dalla guida e rivedere i margini prima di confermare. Se la proposta supera il limite di catture, GuidaTV mostra le registrazioni coinvolte e chiede conferma.
- **Ricontrolla guida**, in **Altre azioni**, chiede un aggiornamento della guida tra 90 e 15 minuti prima della cattura. La prenotazione mostra se il nuovo orario è coperto dai margini e il contatore segnala gli orari che escono dalla finestra di cattura.
- **Annulla**, in **Altre azioni**, rimuove una prenotazione futura.
- **Altre azioni → +15 min** o **+30 min** estende una cattura in corso. **Ferma e salva** trasferisce al NAS quanto già acquisito. Se interrompi la cattura prima della fine del programma, la registrazione è contrassegnata come parziale.

### Salvare gli MP4 e archiviare i film

GuidaTV cattura in MPEG-TS nel volume locale e trasferisce al NAS un MP4. Quando il flusso HLS dichiara più risoluzioni, sceglie la più alta con l’audio associato. A parità di risoluzione preferisce il bitrate più alto. Se la variante scelta non parte, prova le tracce predefinite. Audio e video vengono copiati senza ricodifica. Se la copia dell’audio AAC fallisce per un errore del filtro ADTS, GuidaTV ricodifica l’audio e conserva il video originale. In **Registrazioni** trovi la risoluzione, i fotogrammi al secondo e il codec video rilevati, quando disponibili.

Se il trasferimento fallisce, il file resta in locale e viene ritentato dopo un minuto. In **Registrazioni** trovi il prossimo tentativo, durata e dimensione quando disponibili e un contatore dei nuovi esiti per browser. **Salvate** mostra dieci registrazioni alla volta e si riallinea mentre è aperto se sposti o elimini un file dal NAS. I file sul NAS si conservano finché li gestisci tu.

Per salvare i film in una cartella separata sullo stesso NAS, imposta `GUIDATV_SMB_MOVIE_SHARE` nel file `.env`, ad esempio `//nas.local/Video/Film registrati`. La scelta vale per i nuovi trasferimenti. Per i film riconosciuti GuidaTV usa il titolo nel nome del file e aggiunge l’anno, se disponibile.

- **The Movie Database**. Le schede dei film, in guida e tra le registrazioni, mostrano il link quando GuidaTV trova lo stesso titolo. Se la guida indica l’anno di uscita, la ricerca ammette un anno di differenza. La ricerca pubblica funziona senza configurazione e i risultati vengono salvati nel volume dati. Per usare l’API ufficiale, accedi al tuo account TMDB, richiedi una chiave e imposta `TMDB_API_KEY` nel file `.env` con la chiave API o il token di lettura. [Impostazioni API di TMDB](https://www.themoviedb.org/settings/api)
- **Synology Video Station**. Imposta `RECORDINGS_VSMETA=1` per salvare un file `.mp4.vsmeta` accanto al film con i metadati della guida e, quando scaricabile, la copertina JPEG. Indicizza la cartella di destinazione come **Film** in Video Station.

### Riprodurre con VLC, nel browser o in Jellyfin

**Riproduci** usa il player configurato in **Impostazioni**. Su Mac, la playlist M3U usa per impostazione predefinita il volume SMB montato nel Finder sotto `/Volumes`. Puoi indicare un percorso diverso o scegliere **Indirizzo SMB** per aprire il collegamento diretto. Via Tailscale imposta `GUIDATV_SMB_TAILSCALE_HOST` con l’indirizzo Tailscale o il nome MagicDNS del NAS. Il dispositivo deve poter accedere a SMB e VLC può chiedere le credenziali.

Per abilitare **Nel browser**, imposta `RECORDINGS_BROWSER=1` in `.env`. Crea `browser.password` accanto a `smb.credentials` con la password su una sola riga, leggibile dal container. Puoi generarne una con `(umask 077 && openssl rand -hex 24 > ~/.config/guidatv/browser.password)`. Applica con `docker compose up -d --no-deps web` e usa la password nella finestra del player. Per accedere da fuori casa usa HTTPS o la tua rete Tailscale.

Il player web legge l’MP4 dal NAS e salva il punto di visione nel browser. Puoi scegliere **Riprendi** o **Vai all’inizio previsto** per saltare il margine di registrazione. La compatibilità audio e video dipende dai codec supportati dal browser.

**Apri in Jellyfin** compare sulle registrazioni salvate dopo che Jellyfin ha indicizzato il file. In `.env` imposta `GUIDATV_JELLYFIN_URL` con l’indirizzo che apri dal browser e `GUIDATV_JELLYFIN_API_KEY` con una chiave generata nella dashboard di Jellyfin. Imposta `GUIDATV_JELLYFIN_TV_PATH` e/o `GUIDATV_JELLYFIN_MOVIE_PATH` con le cartelle delle registrazioni come le vede Jellyfin, per esempio `/media/film` nel suo container. Se Docker raggiunge Jellyfin a un indirizzo diverso, usa `GUIDATV_JELLYFIN_API_URL`. Puoi limitare la ricerca a una libreria con `GUIDATV_JELLYFIN_LIBRARY_ID`. [Configurare le librerie di Jellyfin](https://jellyfin.org/docs/general/server/libraries/)

### Registrare da RaiPlay e TV8

Con un NAS configurato, imposta `RECORDINGS_RAI=1` o `RECORDINGS_TV8=1` per abilitare le sorgenti sperimentali dei player ufficiali. Per RaiPlay sono supportati Rai 1, Rai 2, Rai 3, Rai 4, Rai 5, Rai Movie, Rai Premium, Rai Gulp, Rai Yoyo, Rai Storia, Rai News 24, Rai Sport e Italiana. Valgono i limiti geografici e gli oscuramenti del flusso. GuidaTV richiede un nuovo indirizzo al player ufficiale a ogni tentativo. Le interruzioni possono lasciare salti nel video o produrre una registrazione parziale.

## Guida, dirette e registrazioni in Jellyfin

### Plugin GuidaTV per Jellyfin 12.4

Il plugin aggiunge i canali e la guida a **TV in diretta**. Le prenotazioni dalla guida, con i relativi margini, passano alla stessa coda di GuidaTV. Puoi modificarle o annullarle da entrambe le interfacce. I file vengono archiviati sul NAS con le impostazioni di GuidaTV. **Registra la serie** segue il titolo su quel canale, con i margini predefiniti di GuidaTV.

In **TV in diretta → Programmazione** trovi le prenotazioni della coda di GuidaTV. I file già salvati si vedono nelle librerie Jellyfin del NAS. La raccolta **Film da registrare** mostra i titoli in ricerca, da confermare e già programmati. Puoi gestirli dal pannello **Plugin → GuidaTV → Impostazioni** oppure direttamente dalla raccolta con l’estensione Web qui sotto.

[Schermate dell’integrazione con Jellyfin](#jellyfin)

1. Genera un token con `openssl rand -hex 32`, impostalo in `.env` come `GUIDATV_LIVETV_BACKEND_TOKEN` e applica con `docker compose up -d --build web`.
2. Con il .NET 10 SDK esegui `dotnet build jellyfin-plugin -c Release`. Copia `jellyfin-plugin/bin/Release/net10.0/GuidaTV.Jellyfin.dll` nella sottocartella `GuidaTV` dei plugin di Jellyfin. Nell’immagine Docker ufficiale il percorso è `/config/plugins/GuidaTV/`.
3. Crea `/config/plugins/configurations/GuidaTV.Jellyfin.xml` con l’URL di GuidaTV raggiungibile da Jellyfin e lo stesso token. Mantieni il file leggibile soltanto dall’utente di Jellyfin.

   ```xml
   <GuidaTvConfiguration>
     <BaseUrl>http://host.docker.internal:8085</BaseUrl>
     <Token>IL_TOKEN_GENERATO</Token>
   </GuidaTvConfiguration>
   ```

4. Se avevi aggiunto un sintonizzatore M3U di GuidaTV, rimuovilo dalla configurazione di Jellyfin per evitare canali doppi. Riavvia Jellyfin e avvia **Aggiorna guida** dalle attività pianificate.

Per abilitare i comandi nella raccolta **Film da registrare** e il link TMDB nella finestra dei film in guida, aggiungi questo tag prima di `</body>` in una copia dell’`index.html` di Jellyfin Web.

```html
<script type="module" src="ConfigurationPage?name=guidatvfilmsweb&amp;v=1.1.5"></script>
```

In Docker puoi montare la copia in sola lettura su `/jellyfin/jellyfin-web/index.html`. Parti dall’`index.html` della versione di Jellyfin che usi e rigenera la copia a ogni aggiornamento di Jellyfin Web. I comandi della raccolta richiedono il permesso di gestire le registrazioni.

### M3U e XMLTV

Nella configurazione di **TV in diretta** di Jellyfin aggiungi un sintonizzatore M3U e una guida XMLTV. Usa l’indirizzo di GuidaTV raggiungibile da Jellyfin, seguito da questi percorsi.

- M3U `/api/livetv/channels.m3u?channels=rete4,20mediaset`
- XMLTV `/api/livetv/guide.xml?channels=rete4,20mediaset`

Il parametro `channels` accetta gli ID dei canali separati da virgole. Puoi ometterlo per esportare tutti i canali con una diretta disponibile come flusso, incluse le sorgenti RaiPlay e TV8 quando abilitate. I canali per cui GuidaTV offre soltanto un collegamento al sito dell’emittente restano fuori. In questa configurazione il pulsante **Registra** di Jellyfin usa la coda nativa di Jellyfin. [Configurazione TV in diretta di Jellyfin](https://jellyfin.org/docs/general/server/live-tv/setup-guide/)

## Schermate

### Desktop

![Griglia oraria della Guida TV su desktop](docs/screenshots/desktop-grid.png)

<details>
<summary>Vista Adesso e scheda del programma</summary>

![Programmi in onda nella vista Adesso su desktop](docs/screenshots/desktop-now.png)

![Scheda delle qualifiche del GP del Portogallo su desktop](docs/screenshots/desktop-programme.png)

</details>

### iPhone

| Adesso | Griglia | Scheda programma |
| --- | --- | --- |
| [![Programmi in onda nella vista Adesso su iPhone](docs/screenshots/iphone-now.jpg)](docs/screenshots/iphone-now.jpg) | [![Griglia oraria della Guida TV su iPhone](docs/screenshots/iphone-grid.jpg)](docs/screenshots/iphone-grid.jpg) | [![Scheda delle qualifiche del GP del Portogallo su iPhone](docs/screenshots/iphone-programme.jpg)](docs/screenshots/iphone-programme.jpg) |

### Jellyfin

![Film da registrare in Jellyfin Web, con ricerca TMDB, locandine e stato di ogni titolo](docs/screenshots/jellyfin-film-da-registrare.png)

<details>
<summary>Diretta TV, guida e scheda film</summary>

![Programmi in onda nella sezione Diretta TV di Jellyfin](docs/screenshots/jellyfin-programmi.png)

![Griglia del palinsesto di GuidaTV in Jellyfin](docs/screenshots/jellyfin-guida.png)

![Scheda di un film dalla guida, con pulsante TMDB e comando Registra](docs/screenshots/jellyfin-scheda-film.png)

![Elenco dei canali disponibili in Jellyfin](docs/screenshots/jellyfin-canali.png)

</details>

<details>
<summary>Registrazioni programmate</summary>

![Registrazioni programmate di GuidaTV nella coda di Jellyfin](docs/screenshots/jellyfin-programmazione.png)

La scheda **Registrazioni** di **Diretta TV** mostra l’archivio del DVR di Jellyfin. I video salvati da GuidaTV sul NAS si trovano nelle librerie Jellyfin configurate per quelle cartelle.

</details>

## Configurazione avanzata

### Numerazione e playlist

Il numero LCN del digitale terrestre, se disponibile, determina l’ordine dei canali. Per personalizzare la numerazione, aggiungi un file `lcn.json` nel volume dati (`/data/lcn.json`) con le chiavi di [server/src/lcn.json](server/src/lcn.json).

Per usare una playlist personalizzata, imposta `GUIDATV_STREAMS_M3U` nel file `.env` con un URL HTTP(S) o un percorso nel container, ad esempio `/streams/local.m3u` per il file `streams/local.m3u` escluso da Git. GuidaTV rilegge la playlist circa ogni sei ore e associa i flussi per `tvg-id` o nome, dando precedenza alla prima corrispondenza. Con `mux="1"`, FFmpeg unisce audio e video HLS in un flusso compatibile con VLC senza ricodifica (`/api/live/<id>.ts`, limite `MAX_MUX` predefinito di 4).

### Sorgenti dei palinsesti e sviluppo

- **epg** usa iptv-org per generare `guide.xml`. Per cambiare il catalogo condiviso, modifica `EXCLUDE` o `ALIAS` in [epg/build-channels.mjs](epg/build-channels.mjs), esegui `node epg/build-channels.mjs` e riavvia il servizio con `docker compose restart epg`. Lo script unisce le sorgenti senza duplicati, dando precedenza a Rai, Mediaset, Sky e Superguida in quest’ordine. Il progetto include uno scraper aggiornato per SuperGuida TV.
- **web** serve l’interfaccia in JavaScript e le API con Node. Conserva in un volume l’ultima guida valida. Mostra i canali con dati disponibili e usa i loghi XMLTV, con [server/src/logos.json](server/src/logos.json) come riserva.

Per eseguire i test del server, usa `cd server && npm install && npm test`.

## English overview

GuidaTV is a self-hosted TV guide and PVR for Italian television. Browse what’s on, search the programme grid, and choose which channels to show. Live and upcoming Prime Video sports events link to the official service and support calendar reminders for upcoming events. With an SMB NAS, you can schedule single TV programmes or series, save them as MP4s, and optionally play them in the browser.

Docker Compose starts the guide without a NAS. The interface is in Italian, and the bundled channels and recording sources are specific to Italian broadcasters.

[Quick start with Docker](#installazione-rapida-con-docker) · [SMB NAS setup](#abilitare-le-registrazioni-sul-nas) · [Custom XMLTV and M3U setup](docs/international-setup.md) · [United States](docs/setup-us.md) · [Europe](docs/setup-europe.md)
