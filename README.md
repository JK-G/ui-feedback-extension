# UI Feedback (wtyczka Chrome)

Panel boczny Chrome do testowania UI. W sesji testów zapisujesz uwagi, a wtyczka sama dopisuje do każdej stronę lub ścieżkę stron, błędy konsoli, nieudane żądania i kliknięcia. Dokładasz zrzuty, oznaczone elementy i nagrania, a na końcu eksportujesz całą sesję jako ZIP albo raport Markdown. Dane zostają na twoim komputerze.

*English: a Chrome side panel for UI testing sessions. Each note gets its page or click path, console errors, failed requests and clicks attached automatically. Add screenshots, marked elements and screen recordings, then export the session as a ZIP or a Markdown report. Nothing leaves your machine. The interface is in Polish.*

## Instalacja

Wtyczkę instalujesz z folderu, w trybie dewelopera. Potrzebny jest Chrome 116 lub nowszy.

1. Pobierz [ZIP z kodem](https://github.com/JK-G/ui-feedback-extension/archive/refs/heads/main.zip) i rozpakuj go. Dostaniesz folder `ui-feedback-extension-main`. Połóż go w miejscu, w którym może zostać, bo Chrome wczytuje wtyczkę z tego folderu przy każdym uruchomieniu.
2. Otwórz `chrome://extensions`.
3. Włącz **Tryb dewelopera** (prawy górny róg).
4. Kliknij **Załaduj rozpakowane** i wskaż rozpakowany folder, czyli ten, w którym leży `manifest.json`.
5. Przypnij ikonę wtyczki. Kliknięcie ikony (albo `Alt+Shift+F`) otwiera panel boczny.
6. Karty otwarte przed instalacją odśwież, żeby logi konsoli zbierały się od początku ładowania strony.

Zamiast pobierać ZIP możesz sklonować repozytorium:

```
git clone https://github.com/JK-G/ui-feedback-extension.git
```

### Aktualizacja

Pobierz nowy ZIP, podmień zawartość tego samego folderu i kliknij ikonę odświeżania na karcie wtyczki w `chrome://extensions`.

Folder musi zostać pod tą samą ścieżką. Chrome rozpoznaje rozpakowaną wtyczkę po ścieżce, więc po przeniesieniu folderu nie pokaże zapisanych sesji. Przed aktualizacją zrób „Eksport ZIP” ważnych sesji: taki plik wczytasz z powrotem przez „Wczytaj z pliku”.

## Jak działa (v0.4)

Pracujesz w **sesji testów** (np. „Testy: app.example.com · 25.11”). Na górze panelu piszesz bieżącą uwagę, „Dodaj uwagę” (`Ctrl+Enter`, na Macu `⌘↵`) odkłada ją na listę poniżej. Uwagi się kumulują, każdą można rozwinąć i edytować (opis, strony, załączniki). Eksport robisz na końcu, dla całej sesji.

**Zakres uwagi ustala się sam:**
- pusta uwaga pokazuje bieżącą stronę („Teraz”) i podąża za tobą,
- pierwsze słowo albo załącznik przypina uwagę do tej strony,
- przejście na inną stronę w trakcie (link, zmiana widoku w aplikacji, przełączenie karty) dopisuje ją do ścieżki,
- wyczyszczenie opisu (i brak załączników) wraca do jednej, bieżącej strony,
- zbędną stronę ze ścieżki usuwasz krzyżykiem.

**Dane strony zbierają się automatycznie** dla każdej strony uwagi: błędy i ostrzeżenia konsoli, nieudane żądania, wyjątki JS, kliknięcia, urządzenie, okno, czasy ładowania. Pigułka przy stronie („2 błędy”, „bez błędów”) rozwija podgląd. Wszystko trafia do eksportu.

| Narzędzie | Co robi |
|---|---|
| Ekran | Zrzut widocznej części karty. |
| Cała | Zrzut całej długości strony (na chwilę pojawia się pasek „wtyczka debuguje tę kartę”), limit 20 000 px. |
| Fragment | Przeciągasz prostokąt na stronie. |
| Element | Klikasz element: zrzut z obrysem + selektor, wymiary, style. |
| Pinezka | Klikasz miejsce na stronie i wpisujesz komentarz w dymku obok. Enter dodaje gotową uwagę na listę, bez ruszania tej pisanej w edytorze. Zrzut robi się sam: wycinek wokół małego elementu (z obrysem i danymi elementu) albo wokół klikniętego punktu. |
| Nagraj | Nagranie karty, okna lub ekranu (WebM); w raporcie widać, które strony przypadły na które sekundy. |

**Skróty narzędzi zaznaczania** (działają przy otwartym panelu):

| Narzędzie | Z każdego miejsca | W panelu, poza polem tekstowym |
|---|---|---|
| Fragment | `Alt+Shift+S` | `S` |
| Element | `Alt+Shift+C` | `C` |
| Pinezka | `Alt+Shift+P` | `P` |

**Narzędziownik pod myszą:** przytrzymaj prawy przycisk na stronie przez sekundę, nie ruszając myszą. Pierścień przy kursorze pokazuje odliczanie, potem otwiera się lista narzędzi (Pinezka, Element, Fragment, Ekran, Cała strona). Wybór zmieniasz kółkiem albo ruchem myszy, a strona od razu pokazuje, co narzędzie obejmie: wycinek pinezki, obrys elementu, ramkę ekranu. Puszczenie przycisku uruchamia narzędzie. Pinezka i Element biorą miejsce, w którym zacząłeś trzymać przycisk, bez dodatkowego klikania. Kółko w trakcie trzymania otwiera listę bez czekania, `Esc` ją zamyka. Krótki prawy klik działa jak zwykle. Gest działa na Windowsie przy otwartym panelu. Na Macu i Linuksie menu kontekstowe otwiera się już przy wciśnięciu przycisku, więc gest nie zadziała.

`Esc` albo ten sam skrót jeszcze raz anuluje zaznaczanie. Skróty zmienisz w `chrome://extensions/shortcuts`. Jeśli po aktualizacji wtyczki nie działają, ustaw je tam ręcznie.

**Eksport sesji (ZIP):** `raport.md` (spis uwag + każda uwaga ze stronami, błędami i załącznikami), `dane.json`, `media/`. **Eksport MD** pobiera sam raport jako plik `.md` (bez zrzutów i nagrań), „Kopiuj” daje raport do schowka, a w rozwiniętej uwadze jest „Kopiuj jako Markdown” dla pojedynczej uwagi (np. do ClickUp).

**Sesje (przycisk „Sesje” u góry):** lista ostatnich sesji (otwórz, zapisz do pliku, usuń), „+ Nowa sesja” i „Wczytaj z pliku”. Plik ZIP z „Eksport ZIP” jest jednocześnie zapisem sesji: wczytasz go na innym komputerze albo przekażesz dalej (działa też po przepakowaniu, np. przez Findera). Sesja zapisuje się automatycznie, stan widać w nagłówku („Zapisano 14:02”). Usunięte sesje leżą 14 dni w „Ostatnio usuniętych”.

**Historia i cofanie:** strzałka w nagłówku (albo `Ctrl+Z` / `⌘Z` poza polem tekstowym) cofa ostatnią zmianę: dodanie lub usunięcie uwagi, załącznika, strony ze ścieżki, wyczyszczenie edytora, serię edycji tekstu. Ikona zegara otwiera historię zmian, z której można wrócić do dowolnego momentu (obecny stan też trafia do historii). Usunięcia pokazują toast z „Cofnij”.

Przyciski w panelu pokazują skróty z Maca (`⌘`). Na Windowsie i Linuksie te same skróty działają z `Ctrl`.

## Uprawnienia

Chrome przy instalacji ostrzeże, że wtyczka może czytać dane na wszystkich stronach. Każde uprawnienie ma jedno zastosowanie:

| Uprawnienie | Do czego służy |
|---|---|
| `sidePanel` | Panel boczny. |
| `storage`, `unlimitedStorage` | Zapis sesji, zrzutów i nagrań w przeglądarce. |
| `<all_urls>`, `tabs`, `activeTab` | Skrypty zbierające logi konsoli i kliknięcia na testowanej stronie, adres i tytuł karty, zrzut widocznej części karty. |
| `scripting` | Dołączenie tych skryptów do karty, w której jeszcze ich nie ma. |
| `webNavigation` | Ścieżka stron: przejścia, zmiany widoku w aplikacji, kotwice. |
| `debugger` | Tylko zrzut całej strony („Cała”). Wtyczka podłącza się na czas zrzutu i od razu odłącza. |
| `downloads` | Zapis eksportu do pliku. |

## Prywatność

- Wszystko zostaje lokalnie (`chrome.storage` + IndexedDB), nic nie jest wysyłane na zewnątrz.
- Logi i kliknięcia zbierają się tylko wtedy, gdy panel jest otwarty.
- Przy kliknięciach w polach formularzy zapisywana jest tylko nazwa lub placeholder pola, nigdy wpisana wartość.
- Logi konsoli strony mogą zawierać dane z aplikacji. Przed wysłaniem paczki dalej przejrzyj `dane.json`.

## Ograniczenia wersji 0.4

- Dyktowanie: przycisk mikrofonu jest zaślepką. Panel boczny Chrome nie potrafi sam poprosić o dostęp do mikrofonu, więc wymaga osobnej strony z jednorazową zgodą (do zrobienia w kolejnej wersji).
- Logi zbierają się z głównej ramki strony, nie z iframe'ów (np. widget osadzony w ramce).
- Strony `chrome://`, Chrome Web Store i inne strony systemowe są zablokowane dla wtyczek.
- Zrzut całej strony przy elementach `position: fixed` pokazuje je raz, w miejscu z góry strony; obrazki ładowane leniwie mogą być puste.
- Pliki usuniętych załączników zostają na dysku do ponownego otwarcia panelu (żeby cofanie mogło je przywrócić), a pliki sesji z kosza do jej trwałego usunięcia.
- Historia trzyma ostatnie 30 kroków na sesję.

## Struktura

```
manifest.json          MV3, uprawnienia
background.js          otwieranie panelu ikoną, włączanie zbierania logów i kliknięć na czas otwartego panelu
content/hook-main.js   przechwytywanie konsoli, wyjątków, fetch/XHR (świat strony)
content/agent.js       kontekst urządzenia, wybór elementu i fragmentu, pinezka, kliknięcia
sidepanel/             UI panelu: sesje, ścieżka stron, zrzuty, nagrywanie, eksport
viewer/                podgląd załącznika w nowej karcie
lib/                   IndexedDB, zapis i odczyt ZIP, raport Markdown
```

Kod to czysty JavaScript bez zależności i bez kroku budowania. Po zmianie w plikach wystarczy odświeżyć wtyczkę w `chrome://extensions`.

## Licencja

[MIT](LICENSE)
