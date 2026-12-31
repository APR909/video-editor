# Editor de Vídeo

Editor de vídeo que funciona entero en el navegador: recorta y ordena clips, añade rótulos y filtros de color, y exporta un MP4 (o WebM si el navegador no puede codificar H.264). Nada se sube a ningún servidor.

**Demo:** [https://apr909.github.io/video-editor/](https://apr909.github.io/video-editor/)

Interfaz en español e inglés (`ES` / `EN` en la cabecera, o `?lang=en` / `?lang=es`).

## Qué hace

- Importa uno o varios vídeos (arrastrar o elegir archivos).
- Recorta cada clip, córtalo en el cabezal, reordénalos, silencia o ajusta el volumen.
- Muestra la forma de onda de cada clip y marca el tramo recortado.
- Deshacer y rehacer, velocidad, escala, posición, recorte de encuadre y fundidos de audio.
- Fundidos cruzados entre clips consecutivos.
- Rótulos de texto con inicio, fin, posición, tamaño y color.
- Reordenar clips arrastrándolos en la línea de tiempo.
- Filtros de brillo, contraste, saturación, tono, temperatura, matiz y viñeta, con preajustes.
- Fundidos de imagen y transiciones de fundido cruzado, fundido a negro o barrido.
- Vista previa en canvas y exportación local del resultado.
- Mejoras de uso: etiquetas y valores en el Inspector, doble clic en un deslizador para restablecerlo, duplicar clips y aviso antes de salir con cambios.
- Zoom de la línea de tiempo (− / +, deslizador, Ctrl + rueda, Mayús+Z para ajustar) e imán que pega el cabezal a los bordes de los clips (N).
- Atajos de teclado: Espacio reproduce, ←/→ avanza un fotograma, Mayús+←/→ un segundo, ↑/↓ salta de clip, Inicio/Fin va al principio o al final, B corta, Supr borra, Ctrl+D duplica, Ctrl+Z deshace y Ctrl+Mayús+Z o Ctrl+Y rehace. Pulsa ? para verlos todos.

Todo el procesamiento ocurre en tu dispositivo. Los archivos originales no se modifican.

### Exportar en MP4 o AVI

Hay dos botones de exportación, «MP4» y «AVI», en la barra superior, y «Exportar MP4» y «Exportar AVI» en el bloque Exportar del Inspector. Están desactivados mientras la línea de tiempo no tiene clips y se activan en cuanto hay uno (también al deshacer o rehacer). El AVI es un archivo RIFF real con vídeo MJPEG y audio PCM de 16 bits, compatible con VLC y el Reproductor de Windows; incluye lo mismo que el MP4 (efectos, LUT, transiciones, rótulos y audio). Al ser MJPEG, el AVI ocupa bastante más que el MP4. Ambos muestran el progreso y se pueden cancelar.

## Privacidad

100 % local: el editor no envía vídeo, audio ni metadatos a ningún servidor. Los clips viven en memoria del navegador mientras la pestaña está abierta.

## Tecnología

Sitio estático (HTML, CSS y JavaScript, sin paso de compilación):

- **Canvas 2D** para la vista previa, los filtros y los rótulos.
- **WebCodecs** para decodificar y codificar vídeo y audio en el navegador.
- **[Mediabunny](https://mediabunny.dev/)** (vendorizado en `js/vendor/`) para leer contenedores, extraer muestras y muxear el archivo exportado.

## Compatibilidad

Hace falta un navegador con WebCodecs y canvas 2D. Chrome, Edge y otros Chromium recientes son el camino más fiable. Safari y Firefox dependen de su soporte de WebCodecs y de los códecs que puedan codificar; si no hay H.264, la exportación cae a WebM/VP9 cuando el navegador lo permite.

La vista previa usa elementos `<video>` ocultos. Un archivo dañado o un formato que el navegador no pueda leer muestra un error y no deja la interfaz colgada.

## Cómo ejecutarlo en local

No hay dependencias de ejecución. Sirve la carpeta con cualquier servidor estático (los módulos ES no funcionan abriendo `index.html` como `file://`):

```bash
python3 -m http.server 4173
```

Abre [http://127.0.0.1:4173](http://127.0.0.1:4173).

## Tests

Los tests son solo para desarrollo; el sitio publicado sigue siendo estático.

```bash
npm install
npx playwright install chromium
npm test
npm run test:browser
```

`npm test` cubre recorte/fundido, escape HTML y resolución de idioma. `npm run test:browser` recorre la interfaz en Chromium (escritorio 1280×800 y móvil 390×844), en español e inglés.

## Licencia

El código de este proyecto se publica bajo licencia [MIT](LICENSE).

Mediabunny, en `js/vendor/mediabunny.min.mjs`, es obra de Vanilagy y colaboradores y se distribuye bajo la [Mozilla Public License 2.0](https://mozilla.org/MPL/2.0/). El aviso de copyright y la licencia se conservan en `js/vendor/`.

## Filtros, transiciones y efectos propios

- **Filtros propios (.cube):** en el Inspector, dentro de Filtro de color, o en el panel Efectos, pulsa «+ Importar filtro .cube». Se admiten LUT 3D (`LUT_3D_SIZE`, hasta 129) y 1D (`LUT_1D_SIZE`), el formato que exportan DaVinci Resolve, Premiere y otras herramientas. La LUT se aplica a toda la línea de tiempo, con intensidad regulable, y se ve en la vista previa y en el vídeo exportado. Ejemplo: `samples/negativo.cube`.
- **Transiciones propias (.png):** en el panel Efectos, bajo Transiciones, pulsa «+ Importar transición (.png)». Es una imagen en escala de grises, como las máscaras luma de Kdenlive, Shotcut y MLT: las zonas oscuras muestran antes el clip siguiente. Al pulsarla se aplica al clip seleccionado (si no es el último) y también aparece en el desplegable de transición del Inspector. Ejemplo: `samples/barrido-horizontal.png`.
- **Efectos de vídeo:** el panel Efectos tiene un grupo propio con desenfoque, viñeta, grano de película, pixelado, aberración cromática, espejo y enfoque. Se añaden al clip seleccionado y se ajustan o quitan en el Inspector, en «Efectos de vídeo».
- **Efectos propios (.json):** no hay un formato estándar de efectos entre editores, así que se usa un JSON propio que solo elige uno de los efectos incluidos y su intensidad. Nunca se ejecuta código del archivo. Ejemplo `samples/efecto-grano.json`:

```json
{
  "format": "video-editor-effect",
  "version": 1,
  "name": "Grano fuerte",
  "type": "grain",
  "intensity": 0.8
}
```

`type` puede ser `blur`, `vignette`, `grain`, `pixelate`, `chroma`, `mirror` o `sharpen`; `intensity` va de 0 a 1.

Los elementos importados se guardan en el navegador (IndexedDB) y se pueden quitar con ×. Los archivos no válidos o demasiado grandes (LUT hasta 8 MB, PNG hasta 6 MB, JSON hasta 16 KB) muestran un error y no se añaden. Aplicar una LUT, un efecto o una transición se puede deshacer.

## Pista de audio A2

Con «+ Añadir audio (A2)» en Medios, o arrastrando archivos de audio (MP3, WAV, M4A, OGG…) a la zona de importación o a la línea de tiempo, se añaden clips a una pista A2 independiente, con su forma de onda. Cada clip se puede arrastrar por la línea de tiempo y, al seleccionarlo, ajustar en el Inspector su inicio, recorte, volumen y fundidos de entrada y salida, o quitarlo. Debajo de la barra de la línea de tiempo hay un mezclador con volumen y silencio para A1 (el audio de los vídeos) y para A2. La vista previa reproduce la mezcla sincronizada, también al buscar, pausar o repetir. Las exportaciones MP4 y AVI incluyen la misma mezcla, incluso si los vídeos no tienen audio. La duración la marcan los clips de vídeo: el audio que sobresalga del final se corta. Los cambios se pueden deshacer.

## Multipista (V1–V4 y A1–A4), ruedas de color, curvas y reducción de ruido DSP

- **Multipista de vídeo (V1–V4) y audio (A1–A4):** en la barra de la línea de tiempo puedes añadir y quitar pistas hasta **V4** y **A4** («+ Vídeo / − Vídeo», «+ Audio / − Audio»). La pista de rótulos pasa a etiquetarse **T**. **V1** sigue siendo la pista principal magnética; **V2–V4** alojan clips de vídeo superpuestos colocados libremente (las pistas superiores se componen encima) con escala, posición y recorte (imagen sobre imagen / PiP) desde el Inspector. Los clips de V2–V4 son solo visuales (silenciados; el audio vive en **A1–A4**). **A1** es el audio de V1 y **A2–A4** son pistas independientes con controles por pista en el mezclador y selector de pista en el Inspector. La duración total se amplía al último clip de vídeo (V1 o V2–V4). Vista previa, deshacer/rehacer y exportaciones MP4 y AVI mantienen la misma composición. La vista previa reproduce, pausa, busca y vuelve al inicio a lo largo de toda esa duración, también más allá del final de V1 o en una línea de tiempo que solo tiene clips en V2–V4; después de V1 el fondo es negro, igual que en la exportación. La selección es exclusiva: al seleccionar un clip de V1, de A1, de A2–A4 o de V2–V4 se deseleccionan los demás, así que Supr borra el clip seleccionado. Además del «+» de cada cabecera, un clip de V1 seleccionado se puede subir a V2–V4 con «Mover a pista superior» en el Inspector, y un clip superpuesto se puede bajar a V1 con «Mover a V1», reutilizando el medio ya cargado. Cuando hay pistas A3 o A4, el botón de Medios pasa a decir «+ Añadir audio (A2–A4)». Con pistas extra, la línea de tiempo gana altura en escritorio y una pista recién añadida se desplaza a la vista.
- **Ruedas de color (Lift / Gamma / Gain) y curvas RGB:** en el Inspector, dentro de Filtro de color, tres ruedas arrastrables ajustan sombras, medios tonos y altas luces (con deslizador de luminancia y botón de reinicio por rueda) y una curva editable ajusta el canal maestro RGB o los canales R, G y B por separado. Se combinan con los filtros y LUT existentes, se omiten sin coste cuando están en posición neutra y se aplican igual en vista previa (incluso pausada) y en MP4/AVI.
- **Énfasis de voz / reducción de ruido (DSP):** cada pista de audio del mezclador (**A1–A4**) tiene un botón «Voz» y un deslizador de intensidad. Es procesamiento **DSP clásico** (filtro paso alto para zumbidos graves, realce en banda vocal, filtro paso bajo para siseo y puerta de ruido/expansor suave, aplicada igual en la vista previa y en la exportación), no separación de fuentes por IA/ML.

## Asistente IA (chat por órdenes)

El botón **IA** de la barra superior abre un panel plegable de chat que edita la línea de tiempo con órdenes en lenguaje natural (por ejemplo: *«corta los silencios»*, *«borra el clip 2»*, *«pon un título 'Hola' al principio»*, *«baja el volumen de A2 a la mitad»* o *«sube el contraste»*).

El editor sigue siendo 100 % estático y sin servidor: cada usuario configura su propio endpoint compatible con **OpenAI Chat Completions** (`/chat/completions` con *tool/function calling*). La URL, el modelo y la clave API se guardan únicamente en `localStorage` de tu navegador y nunca salen de ahí salvo hacia el endpoint que elijas.

### Ejemplos de configuración

- **OpenAI:** URL base `https://api.openai.com/v1`, modelo `gpt-4o-mini`, con tu clave API.
- **Groq:** URL base `https://api.groq.com/openai/v1`, modelo `llama-3.3-70b-versatile`, con tu clave API.
- **OpenRouter:** URL base `https://openrouter.ai/api/v1`, modelo `openai/gpt-4o-mini`, con tu clave API.
- **Ollama local (sin clave API):** URL base `http://localhost:11434/v1`, modelo con soporte de herramientas como `llama3.1`. Para que el navegador pueda conectarse por CORS, arranca Ollama con:

```bash
OLLAMA_ORIGINS="https://apr909.github.io,http://127.0.0.1:4173" ollama serve
```

Cada turno del asistente se guarda como un único paso en el historial de deshacer (`Ctrl+Z` o el botón **Deshacer este turno** en el chat). La acción *corta los silencios* analiza de forma determinista el audio decodificado de los clips (umbral RMS en dBFS + duración mínima + margen) y recorta los huecos silenciosos en la línea de tiempo.

## Croma (pantalla verde)

Cada clip de vídeo (V1 o superpuesto en V2–V4) tiene en el Inspector un bloque **Croma (pantalla verde)**, distinto del efecto **Aberración cromática**. Al activarlo se puede elegir el color clave (por defecto verde puro `#00FF00`) con el selector de color o con **Elegir de la vista previa** (un clic en el lienzo; Esc cancela), y ajustar **Tolerancia**, **Suavizado de bordes** y **Supresión de derrame**. Los valores por defecto (tolerancia 40 %, suavizado 10 %, derrame 50 %) quitan una pantalla verde típica sin comerse la piel ni los blancos, grises y negros.

En V2–V4 las zonas clave quedan transparentes y se ve la pista inferior. En V1 quedan negras. El resultado es el mismo en la vista previa pausada o en reproducción y en las exportaciones MP4 y AVI. El ajuste se guarda en el clip, entra en deshacer/rehacer y se conserva al dividir, duplicar, cortar silencios o mover el clip entre V1 y una pista superior. No hay guardado de proyecto en archivo: como el resto de ajustes del clip, vive en la sesión. El asistente IA acepta órdenes como *«pon croma verde en el clip de V2»* mediante la herramienta `chroma_key`.
