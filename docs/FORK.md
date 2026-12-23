# Dockge – fork vidaniello

Questo fork aggiunge a Dockge:

- terminali con copia/incolla funzionante anche su HTTP, ridimensionabili e a schermo intero;
- terminale dei servizi con più sessioni in schede, scelta dell'utente e `sh` automatico dove manca `bash`; Console interattiva (Tab, cronologia, nano…), anche nella cartella di uno stack;
- build in uso (numero, commit, data) in Impostazioni → Informazioni, con l'avviso quando ne esce una nuova;
- editor `compose.yaml` / `.env` a schermo intero, log separati per servizio;
- barra laterale ridimensionabile e richiudibile, cartelle virtuali, gruppo "Stack non gestiti" (con le app TrueNAS a parte);
- uno stack resta "attivo" se i container fermi sono usciti con codice 0 (es. init, migrazioni) e almeno un altro è in esecuzione; è "uscito" se uno è uscito con errore o se sono tutti fermi;
- rinomina degli stack, selettore di cartelle dell'host per i volumi, menu degli IP dell'host per le porte;
- avvisi sulle immagini aggiornabili;
- API REST + endpoint MCP per script e assistenti AI, con chiavi API.
  - **solo stack gestiti**: le API vedono e toccano soltanto gli stack gestiti da Dockge (`list_stacks` non mostra gli altri progetti compose dell'host); le operazioni sui file richiedono sempre uno stack gestito e si limitano alla sua cartella e ai volumi dichiarati nel suo compose che stanno nella cartella degli stack o in `DOCKGE_BROWSE_ROOTS` (mai un volume che contenga l'intera cartella degli stack); `list_host_paths` elenca solo cartelle, senza file;
  - file di stack e volumi: `list_files`, `read_file`, `write_file`, `make_dir`, `move_file`, `delete_file`. Sempre con `stack`: percorsi relativi (`./config/app.yml`) o assoluti dei volumi dichiarati nel compose di quello stack; per scrivere nei volumi con percorso assoluto, montali in Dockge senza `:ro`. Un file esistente mantiene proprietario e permessi, uno nuovo prende il proprietario della sua cartella; `lineEnding: "lf"` converte gli a capo di Windows. I punti di montaggio (dataset) e la cartella dello stack non si eliminano;
  - comandi: `exec_in_service` (dentro un servizio avviato), `exec_in_stack_dir` (nel container di Dockge, dalla cartella dello stack) o `exec_in_stacks_dir` (dalla cartella che contiene tutti gli stack; entrambi solo con `DOCKGE_ENABLE_CONSOLE=true`).

Dataset ZFS per stack e volumi: in corso, vedi [ZFS-DESIGN.md](ZFS-DESIGN.md). Dockge riconosce i dataset e, su TrueNAS con l'API configurata, crea come dataset i nuovi stack e i loro volumi.

## Archiviazione ZFS

- **Impostazioni → Archiviazione**: filesystem della cartella degli stack, dataset, se la cartella è la radice del dataset, propagazione del mount, host TrueNAS, spazio libero, eventuali problemi con il rimedio.
- Se la cartella degli stack è su ZFS, la pagina dello stack mostra se lo stack è un dataset e, nell'editor, ogni volume ha un'etichetta: `dataset`, `cartella`, `mancante: Docker crea una cartella`, `dataset esterno`, `nello stack X`, `non visibile`. Un percorso assoluto dentro lo stack propone il relativo (`./nome`) con un clic.
- Il selettore di percorsi mostra il dataset montato su ogni cartella e a quale stack appartiene.
- API: `get_storage_status`, `get_stack_storage`, `create_volume_dataset`, `set_dataset_properties`, `set_volume_permissions`; `get_info` riassume lo stato; `list_host_paths` aggiunge `dataset` e `stack`; `create_stack` accetta `dataset`, `deploy_stack` / `start_stack` / `update_stack` accettano `missingVolumes` e `dryRun`.

### Creazione dei dataset (TrueNAS)

1. In TrueNAS crea un utente dedicato (es. `dockge`, senza shell), un privilegio con il solo ruolo `DATASET_WRITE` assegnato a un suo gruppo, e una chiave API per quell'utente.
2. In **Impostazioni → Archiviazione** inserisci URL (`wss://<ip di TrueNAS>/api/current`, oppure `https://…`), utente e chiave, poi **Salva e verifica**. Con il certificato autofirmato di TrueNAS compare l'impronta: confrontala con quella in System → Certificates e premi **Fidati di questo certificato**.
3. Da quel momento:
   - un nuovo stack può nascere come dataset (`<dataset stacks>/<nome>`, opzione nella creazione, predefinita dalle impostazioni); un dataset vuoto con quel nome creato prima da TrueNAS viene usato;
   - prima di deploy, avvio e aggiornamento, i volumi `./xxx` che non esistono vengono creati come dataset o cartelle (regola: chiedi / dataset / cartella). Con "chiedi" compare un dialogo con tipo, proprietario suggerito e permessi;
   - le proprietà dei nuovi dataset si scrivono nel compose:

```yaml
x-dockge:
  zfs:
    library: { recordsize: 1M }
    pgdata:  { recordsize: 16K, owner: "999:999", mode: "0700" }
```

   Sui dataset esistenti Dockge non cambia niente da solo: se le proprietà differiscono, l'editor mostra `≠ x-dockge.zfs`; un clic sul badge le applica al dataset (dopo conferma).
- **Aggiungi percorso** nei volumi apre il selettore con due schede: **In questo stack** (cartelle e dataset dello stack, oppure un nuovo volume `./nome` con tipo Generico / Database / File grandi e proprietario, scritti in `x-dockge.zfs`; il dataset nasce al deploy) e **Cartella dell'host**. Se all'utente TrueNAS dai anche il ruolo `FILESYSTEM_ATTRS_READ`, la scheda dell'host legge tutto l'host dall'API, senza montare `/mnt` in Dockge.
- Prima di deploy / avvio / aggiornamento, se un volume punta dentro la cartella di **un altro stack** Dockge lo segnala (una volta per percorso): i due stack restano legati.
### Convertire e adottare (stack e volumi esistenti)

- Il riquadro **Archiviazione** nella pagina dello stack elenca i volumi con il loro tipo e due azioni:
  - **Converti in dataset** (una cartella `./volume`, o tutto lo stack con "Converti lo stack in dataset"): Dockge ferma lo stack, fa uno snapshot di sicurezza, sposta la cartella da parte, crea il dataset, ricopia tutto (proprietari, permessi, ACL, link), verifica e riavvia. La cartella originale resta come `<nome>.dockge-backup-<data>` finché non la elimini dallo stesso riquadro. Se qualcosa va storto, la cartella torna com'era.
  - **Sposta nello stack** per un dataset esterno (es. `/mnt/pool/appdata/immich/library`): diventa `./library` dello stack senza copiare niente, e il compose viene corretto. Prima elenca condivisioni SMB/NFS, task e altri stack che lo usano. In TrueNAS 25.04 serve una chiave admin.
- In **Impostazioni → Archiviazione**:
  - se la cartella degli stack è una cartella dentro un dataset, **Script per spostarla in un dataset** genera lo script da eseguire nella shell di TrueNAS;
  - **Cerca dati nascosti** trova il contenuto rimasto sotto un dataset creato sopra una cartella piena, e **Recupera** lo sposta in una cartella visibile accanto.
- API: `convert_to_dataset` (job: `list_jobs`, `get_job`, `cancel_job`), `abort_conversion`, `list_migration_backups`, `delete_migration_backup`, `adopt_dataset`, `get_stacks_folder_script`, `find_hidden_data`, `recover_hidden_data`.

### Snapshot (stack che sono dataset)

- Il riquadro **Snapshot** nella pagina dello stack fa snapshot ricorsivi (compose, `.env` e tutti i volumi nello stesso istante), con etichetta e opzione "ferma i container durante lo snapshot", e li elenca insieme a quelli dei task periodici di TrueNAS.
- Prima di **Aggiorna** Dockge fa uno snapshot automatico (`dockge-auto-…`) e conserva gli ultimi N (Impostazioni → Archiviazione).
- **Rollback**: ferma lo stack, riporta indietro tutti i dataset, lo riavvia. Gli snapshot più recenti vengono distrutti (vengono elencati prima); si conferma scrivendo il nome.
- **Clona come nuovo stack**: crea un nuovo stack dai cloni ZFS dello snapshot, senza avviarlo (cambia `container_name` e porte prima di avviarlo).
- Ruoli TrueNAS: `SNAPSHOT_WRITE` e `SNAPSHOT_DELETE`. In TrueNAS 25.04 rollback e clone sono permessi solo a un amministratore completo.
- API: `list_snapshots`, `create_snapshot`, `clone_stack`, `rollback_snapshot`, `delete_snapshot` (le ultime due solo con l'impostazione "operazioni distruttive via API" e `confirm` uguale al nome), `update_stack` accetta `snapshot`.

- **Elimina** su uno stack che è un dataset chiede se eliminare anche tutti i suoi dataset (con i loro snapshot: serve il ruolo `DATASET_DELETE`, si conferma scrivendo il nome dello stack) oppure solo i container, conservando i dati. La **rinomina** di uno stack che è un dataset rinomina il dataset (in TrueNAS 25.04 serve una chiave admin).
- Per vedere i dataset creati sull'host dopo l'avvio di Dockge, la cartella degli stack va montata con `propagation: rslave`:

```yaml
volumes:
  - type: bind
    source: /mnt/pool/stacks
    target: /mnt/pool/stacks
    bind:
      propagation: rslave
```

L'immagine è pubblicata da GitHub Actions su `ghcr.io/vidaniello/dockge` (tag `latest` da `master`, `1.2.3` dai tag `v1.2.3`).

L'immagine fissa `docker compose` alla **v5.0.2** (binario ufficiale, verificato con SHA-256, in `docker/Dockerfile`). Dalla v5.1.0 compose si ferma con `ParseAddr("…::1/64"): unexpected character, want colon` sulle reti a cui il demone Docker di TrueNAS assegna un gateway IPv6 scritto con il prefisso, cioè su qualsiasi stack. Prima di aggiornarla, provare la nuova versione su TrueNAS.

## File dello stack

- Il riquadro **File** nella pagina dello stack mostra i file della cartella dello stack e, con i pulsanti in alto, dei volumi montati con percorso assoluto (se sono dentro `DOCKGE_BROWSE_ROOTS` e montati in Dockge; per scriverci, senza `:ro`).
- Clic su un file di testo per modificarlo: se ha gli a capo di Windows (CRLF) e è uno script o un file di configurazione, al salvataggio vengono convertiti in LF; c'è la casella "eseguibile". **Salva e riavvia** riavvia il servizio scelto.
- **Scarica cartella** (o la nuvoletta accanto a una cartella) la scarica come `.tar.gz`, con permessi e proprietari, fino a 2 GiB; i link restano link. I file di un database vanno copiati a servizio fermo, o da uno snapshot.
- Carica (anche trascinando i file nel riquadro), scarica, nuova cartella, rinomina, elimina. Un file esistente mantiene proprietario e permessi; uno nuovo prende il proprietario della cartella.
- Le stesse operazioni sono nelle API (`list_files`, `read_file`, `write_file`, …).
- I file dei volumi Docker (`dati:/data`) si vedono solo se monti in Dockge la cartella dei volumi di Docker allo stesso percorso (`docker info -f '{{.DockerRootDir}}'` + `/volumes`) e la aggiungi a `DOCKGE_BROWSE_ROOTS`. Compaiono solo i volumi usati dallo stack. Senza `:ro` si possono anche modificare.

## Volumi Docker

- Il riquadro **Volumi Docker** nella pagina dello stack elenca i volumi che non sono bind mount: con nome, esterni, anonimi, di rete (NFS / CIFS), in memoria (tmpfs) e quelli rimasti da un compose precedente. I loro dati sono fuori dalla cartella dello stack: gli snapshot dello stack non li comprendono.
- **Eliminazione**: il dialogo elenca i volumi che appartengono solo allo stack; restano sul disco, a meno di spuntare la casella e scrivere il nome dello stack. I volumi esterni o usati da altri stack o container non si eliminano mai.
- **Rinomina**: i volumi con nome si conservano; quelli anonimi ripartono vuoti (il dialogo avvisa).
- API: `list_stack_volumes` (`sizes=true` per le dimensioni) e `delete_stack` con `volumes: "destroy"` (serve l'impostazione delle operazioni distruttive e `confirmName`).

## Cartelle della barra laterale

- Il pulsante con la cartella accanto alla ricerca crea una cartella; passando sopra una cartella compaiono "nuova sottocartella", "rinomina" ed "elimina" (solo se vuota).
- Trascina uno stack su una cartella per spostarlo, oppure una cartella su un'altra per annidarla. Mentre trascini, in fondo alla lista compare la zona "primo livello".
- L'ordine si decide trascinando: sulla metà alta o bassa di uno stack lo metti prima o dopo; su una cartella, il quarto alto o basso la mette prima o dopo, il centro sposta dentro. Una linea blu mostra dove finirà. Di default l'ordine è alfabetico (cartelle, poi stack); l'ordine scelto è salvato nel database.
- La rinomina di una cartella si fa sulla sua riga.
- Le cartelle possono restare vuote: l'elenco è salvato nel database di Dockge, la cartella di ogni stack nel suo compose (`x-dockge.folder`). Sul disco gli stack non si spostano.
- Dockge tiene anche una copia della cartella di ogni stack nel suo database: se il compose viene sostituito e perde `x-dockge.folder`, lo stack resta al suo posto con il badge **Allinea**. Nella pagina dello stack si sceglie se riscrivere la cartella nel compose o togliere lo stack dalla cartella. Se compose e copia sono diversi vince il compose.
- Le stesse operazioni sono disponibili nelle API (`list_folders`, `create_folder`, `move_folder`, `delete_folder`, `set_stack_folder`, `align_stack_folder`).

## Home

- Conta gli stack gestiti da Dockge (attivi, usciti, inattivi, aggiornabili); quelli non gestiti sono indicati a parte. Con più agent c'è un gruppo per ciascuno.
- Mostra container, volumi, reti e immagini di tutto l'host, comprese le app di TrueNAS, e quali sono fermi, con problemi o non usati da nessun container. Con ZFS anche spazio libero, dataset e snapshot degli stack.
- Un clic su un numero apre l'elenco. Un volume "non in uso" può contenere dati: uno stack spento con `down` lo riprende quando riparte.

## Mappa

- La voce **Mappa** nel menu mostra come sono collegati stack, reti, volumi e porte. È di sola lettura.
- **Schema**: passando su un elemento, o cliccandolo per fissarlo, si evidenzia tutto ciò che è collegato. Il numero accanto a una rete o a un volume dice quanti stack lo condividono.
- **Reti** e **Volumi e cartelle**: chi usa ogni risorsa e, per i volumi, in quale percorso e se in sola lettura. Senza filtri compaiono anche le risorse non usate.
- **Porte**: le porte pubblicate sull'host e i conflitti, contando anche gli stack fermi. Due servizi sulla stessa porta ma su IP diversi non sono un conflitto.
- Gli stack spenti sono letti dal compose. Quelli non gestiti da Dockge compaiono solo spuntando la casella.
- API: `get_overview`, solo per gli stack gestiti.

## Controllo aggiornamenti delle immagini

- Dockge confronta il digest dell'immagine in uso con quello pubblicato dal registry per lo stesso tag, senza scaricare nulla.
- **Registry privati** (GHCR, GitLab, registry aziendali…): le credenziali sono quelle di `docker login`, lette da `$DOCKER_CONFIG/config.json` o da `/root/.docker/config.json` del container di Dockge (montare la cartella, es. `/root/.docker:/root/.docker`). Il file viene riletto a ogni controllo. Come la CLI `docker`:
  - le voci di `auths` valgono per nome host, comunque siano scritte (`ghcr.io`, `https://ghcr.io/`, `https://ghcr.io/v2/`…);
  - sono accettati `auth`, `username` + `password`, `identitytoken` e `registrytoken`;
  - con `credHelpers` / `credsStore` viene chiamato `docker-credential-<nome>`; se non è presente nel container si usano le voci di `auths`.
- Nel tooltip del badge "controllo fallito" il messaggio distingue "nessuna credenziale per il registry" da "credenziali rifiutate".
- **Registry non raggiungibili direttamente da Dockge** (certificato autofirmato o di una CA aziendale, registry HTTP in `insecure-registries`, nomi o proxy noti solo all'host): se la richiesta diretta fallisce senza risposta (TLS, DNS, connessione, timeout), Dockge chiede il digest al demone Docker (`GET /distribution/{immagine}/json`, tramite il docker.sock, con le stesse credenziali). Il demone usa la configurazione dell'host (`/etc/docker/certs.d`, `insecure-registries`, mirror, proxy) come per `docker pull`, e non scarica l'immagine. Non serve nessuna configurazione in più. Per Docker Hub e gli altri registry raggiungibili resta la richiesta diretta, che Docker Hub non conta nel limite di pull.

## Variabili d'ambiente aggiunte

| Variabile | Default | A cosa serve |
|---|---|---|
| `DOCKGE_BROWSE_ROOTS` | `/mnt` | Cartelle (separate da virgola) che il selettore di percorsi può sfogliare, in sola lettura. Vanno montate nel container **con lo stesso percorso** a sinistra e a destra. |
| `DOCKGE_HOST_IPS` | rilevati | IP dell'host da proporre nel menu delle porte (separati da virgola). Se non impostata, Dockge li rileva avviando per un istante la propria immagine con `--network host`. |
| `DOCKGE_API_PORT` | – | Porta dedicata per API e MCP. Se impostata, la porta principale **non** risponde più su `/api` e `/mcp`. |
| `DOCKGE_API_HOSTNAME` | tutti | IP su cui ascolta la porta API (dentro il container). |
| `DOCKGE_API_SSL_KEY` / `DOCKGE_API_SSL_CERT` / `DOCKGE_API_SSL_KEY_PASSPHRASE` | quelli di `DOCKGE_SSL_*` | Certificato TLS della porta API. |
| `DOCKGE_TRUST_PROXY` | – | Reverse proxy fidati (`true`, numero di salti, oppure IP/subnet separati da virgola, es. `loopback,192.168.1.2`). Dockge si fida di `X-Forwarded-Proto: https` solo da questi. |
| `DOCKGE_API_PUBLIC_URL` | – | Indirizzo pubblico delle API dietro un reverse proxy (es. `https://dockge-api.example.com`), mostrato in Impostazioni → Chiavi API e nell'esempio MCP. In alternativa si scrive nello stesso pannello; la variabile ha la precedenza. |
| `DOCKGE_API_ALLOW_HTTP` | `false` | `true` accetta le chiavi anche su HTTP. Sconsigliato: la chiave viaggia in chiaro. |

## Esempio: TrueNAS SCALE

```yaml
services:
  dockge:
    image: ghcr.io/vidaniello/dockge:latest
    restart: unless-stopped
    ports:
      # Interfaccia web, solo sull'IP di gestione
      - 192.168.1.10:5001:5001
      # API / MCP (HTTPS), solo su questo IP
      - 192.168.1.10:5002:5002
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /mnt/pool/apps/dockge/data:/app/data
      - /mnt/pool/apps/dockge/certs:/certs:ro
      # Stacks: stesso percorso a sinistra e a destra
      - /mnt/pool/stacks:/mnt/pool/stacks
      # Selettore di percorsi dei volumi (sola lettura), stesso percorso
      - /mnt:/mnt:ro
    environment:
      - DOCKGE_STACKS_DIR=/mnt/pool/stacks
      - DOCKGE_BROWSE_ROOTS=/mnt
      - DOCKGE_API_PORT=5002
      - DOCKGE_API_SSL_KEY=/certs/key.pem
      - DOCKGE_API_SSL_CERT=/certs/cert.pem
```

**Su quale IP ascolta?** Con la rete bridge di Docker (il caso normale) il container non vede gli IP dell'host: l'IP si sceglie nella mappatura delle porte, come sopra (`IP_HOST:PORTA_HOST:PORTA_CONTAINER`). `DOCKGE_API_HOSTNAME` serve solo con `network_mode: host` o fuori da Docker.

## API

- REST: `https://<host>:<porta>/api/v1/...`
- Descrizione completa (OpenAPI 3.1, senza chiave): `/api/v1/openapi.json`
- MCP (Streamable HTTP, risposte JSON): `/mcp`

Le chiavi si creano in **Impostazioni → Chiavi API** (serve la password). Si mandano con `Authorization: Bearer dk_...` oppure `X-API-Key: dk_...`.

- **Sola lettura**: elenco e dettaglio degli stack, log, aggiornamenti immagini, cartelle e IP dell'host, reti.
- **Controllo completo**: in più crea / modifica / elimina stack, deploy, start, stop, restart, down, update, rinomina, cartelle, start/stop/restart dei servizi ed **esecuzione di comandi nei container** (`exec_in_service`). Equivale all'accesso root all'host.

Le richieste HTTP vengono rifiutate: serve il TLS di Dockge (`DOCKGE_SSL_*` o `DOCKGE_API_SSL_*`) oppure un reverse proxy HTTPS indicato in `DOCKGE_TRUST_PROXY`. Dopo 10 tentativi falliti in un minuto un IP viene bloccato per un minuto.

Esempi:

```bash
curl -H "Authorization: Bearer $DOCKGE_KEY" https://192.168.1.10:5002/api/v1/stacks
curl -H "Authorization: Bearer $DOCKGE_KEY" "https://192.168.1.10:5002/api/v1/stacks/web/logs?service=app&tail=100"
curl -X POST -H "Authorization: Bearer $DOCKGE_KEY" -H "Content-Type: application/json" \
     -d '{"command": "ls -la /config"}' https://192.168.1.10:5002/api/v1/stacks/web/services/app/exec
```

### Collegare un assistente AI (MCP)

Configurazione per un client MCP che supporta i server HTTP (es. Claude Code: `claude mcp add --transport http dockge https://192.168.1.10:5002/mcp --header "Authorization: Bearer dk_..."`):

```json
{
  "mcpServers": {
    "dockge": {
      "type": "http",
      "url": "https://192.168.1.10:5002/mcp",
      "headers": { "Authorization": "Bearer dk_..." }
    }
  }
}
```

Con una chiave in sola lettura l'assistente vede solo gli strumenti di lettura. Con un certificato autofirmato il client deve fidarsi del certificato (o usa un reverse proxy con un certificato valido).

## Compatibilità con una installazione Dockge esistente

- **Cartella `data`**: all'avvio viene aggiunta la tabella `api_key` e alcune impostazioni (`imageUpdate*`). Si può tornare all'immagine originale: Dockge segnala la migrazione sconosciuta come avviso e parte normalmente.
- **Cartella degli stack**: i file non vengono toccati finché non li modifichi. Le cartelle virtuali aggiungono `x-dockge: folder: ...` al compose: Docker e il Dockge originale lo ignorano. La rinomina può aggiungere `name:` ai volumi con nome.
- **`.env`**: questo fork salva davvero il `.env` modificato dall'interfaccia (nel codice di partenza veniva perso).
- Prima di cambiare immagine conviene comunque fare una copia di `data/dockge.db`.
