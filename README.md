# App Catalogo (GitHub + Neon + Render)

Web app per catalogare oggetti con albero luoghi fino a 4 livelli, classificazioni, tag, note, ricerca multi-campo e PWA per iPhone/PC.

## Avvio rapido locale
1. Crea un database su Neon e copia la `DATABASE_URL`.
2. Esegui `server/schema.sql` nel SQL Editor di Neon.
3. Configura `server/.env` partendo da `server/.env.example`.
4. Installa dipendenze e avvia:
   ```bash
   cd server
   npm install
   npm start
   ```
5. Apri `http://localhost:3000`.
