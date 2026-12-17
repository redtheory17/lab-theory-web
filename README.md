# Lab Theory (web)

Versione web di Lab Theory per iPhone: legge le coperture da Google Calendar e copia quelle prese nel proprio calendario.
File statici, nessun server e nessuna dipendenza.

- `core.js` logica, `google.js` accesso e API, `app.js` interfaccia, `demo.js` calendari finti (si apre con `?demo`)
- `config.js` id del client OAuth di Google; l'URI di reindirizzamento è l'indirizzo della pagina
- prove: `npm test`; in locale: `python3 -m http.server`
