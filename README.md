# Rochade

Schlichte Schach-App für Pass-and-Play auf einem Handy, mit verstecktem Stockfish-Souffleur für einen Prank unter Freunden. Läuft komplett im Browser, Stockfish 19 (lite, single-threaded) rechnet lokal per WebAssembly.

## Bedienung

| Was | Wie |
|---|---|
| Hinweis (Standard: Koordinaten) | Buchstabe und Zahl des Zielfelds am Brettrand sind einen Tick kräftiger als die übrigen. Kein Drücken nötig. |
| Hinweis (Modus Punkt) | Untere Spielerleiste gedrückt halten. Ein winziger blasser Punkt erscheint im Zielfeld. Loslassen blendet ihn aus. |
| Geheime Einstellungen | Logo oben links ca. 1 Sekunde gedrückt halten |
| Auflösung | Dreimal schnell aufs Logo tippen |

Geheime Einstellungen: Anzeige (Koordinaten oder Punkt), Farbe, die Hilfe bekommt (Weiß / Schwarz / Aus), menschlicher Modus (zeigt manchmal den zweit- oder drittbesten Zug, wenn er höchstens 0,7 Bauern schlechter ist), Bedenkzeit der Engine, Startfeld zusätzlich markieren.

Das Brett dreht sich nie automatisch. Partie und Einstellungen bleiben nach dem Neuladen erhalten.

## Lizenzen

- Stockfish.js (GPLv3): `engine/`, siehe `engine/COPYING-stockfish.txt`
- chess.js (BSD-2-Clause): `lib/chess.js`, siehe `lib/chess.js.LICENSE`
- Figuren: Wikimedia Commons (Cburnett, Rfc1394), CC BY-SA 3.0, angepasst von cm-chessboard
