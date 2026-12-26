# Wohnmobil-Navi

Navigation im Browser, die Höhe, Breite, Gewicht und Länge des Wohnmobils berücksichtigt.
Der Ordner muss auf einer https-Adresse liegen, sonst gibt das Handy den Standort nicht frei.

- `index.html`: Oberfläche, `nav.js`: Navigationslogik, `leaflet/`: Kartenbibliothek
- Test: `node --test`
- Am PC ausprobieren: `python3 -m http.server`, dann http://localhost:8000 öffnen

Dienste (kostenlos, ohne Garantie, nur für private Nutzung in kleinem Umfang): Routing Valhalla/FOSSGIS,
Karte OpenStreetMap, Suche Photon/komoot,
Gewichtsbeschränkungen Overpass. Standort, Ziel und Fahrzeugmaße gehen zur Berechnung an diese Dienste.
