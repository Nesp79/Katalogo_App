# Katalogo_App v2 (GitHub + Neon + Render)

Novità v2:
- Campo `Tipologia` rinominato in `Oggetto` (`item_name` / `item_type` mantenuto in risposta per retrocompatibilità)
- Ordine campi form: Luogo, Oggetto, Descrizione, Classificazione, Quantità (compatto), Note, Tag
- Data inserimento (`created_at`), Data Controllo (`check_date`), flag Controllo (`needs_check` = azione richiesta)
- Immagine (upload compresso base64/dataURL con anteprima e lightbox al clic)
- Filtro rapido "Solo Controllo attivo" nella ricerca
- Menù laterale più curato con badge conteggio azioni e Dashboard iniziale di riepilogo
- Fix `getNextCode` in PostgreSQL con `regexp_match` (risolve `22P02`)
