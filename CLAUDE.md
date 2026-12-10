# CLAUDE.md — ChemaSport ER

Tienda online + sistema interno (POS, inventario, comisiones, guías de envío) de **ChemaSport ER**, tienda de camisetas de fútbol en Costa Rica. Moneda: colones (`₡`). Idioma del código, UI y commits: **español**.

- Producción frontend: `https://chemasporter.com` (también `chemasport-er.onrender.com`)
- Producción backend: `https://chemas-sport-er-backend.onrender.com` (Render)
- Diseñado por Beesoft.

## Comandos

```bash
npm run dev                 # raíz: levanta api + frontend con concurrently
npm run dev --prefix api    # nodemon server.js (puerto PORT o 5000)
npm run dev --prefix frontend   # vite (5173)
npm run build --prefix frontend # vite build (genera también sw.js de la PWA)
npm run lint --prefix frontend  # eslint
node api/seedSuperUser.js   # (re)crea el súper usuario
```

No hay tests. No hay TypeScript. Verificar cambios con `npm run build --prefix frontend` y `npm run lint`.

## Estructura

```
api/                       Express 5 + Mongoose 8 (ESM, top-level await)
  server.js                CORS (lista allowedOrigins), socket.io, montaje de rutas
  middleware/attachUser.js Lee Bearer JWT (si existe) o header x-user → req.user
  models/                  Product, User, History, Guia, TiendaFactura
  routes/
    productRoutes.js       CRUD productos, lock/unlock, ventas (PUT), anular, subida a Cloudinary (multer memoria)
    tiendaRoutes.js        POS de tienda física: emitir factura (Alegra / interno), resumen, PDF, ajuste stock
    alegraRoutes.js        Facturación electrónica Hacienda vía API de Alegra (contactos, cédula, tiquete)
    correosRoutes.js       API Correos de Costa Rica (provincias/cantones/distritos, generar guía). Define su propio modelo GuiaCorreos inline
    guiasRoutes.js         Guías manuales (modelo Guia)
    saleRoutes.js          Anular ventas
    historyroutes.js       Bitácora de acciones (History)
    authRoutes.js          register / login / users
    pdfRoutes.js           /api/export-products-pdf (pdfkit)
frontend/                  React 19 + Vite 7 + PWA (vite-plugin-pwa / workbox)
  index.html               ⚠️ Carga Tailwind 2.2.19 por CDN (ver "Estilos")
  src/App.jsx              Router, estado global (productos, filtros, usuario, paginación), socket.io
  src/components/          Un archivo por pantalla/modal (algunos de 1000–2000 líneas)
  src/utils/tallaPorTipo.js Tallas por categoría
  src/i18n/                i18next (es por defecto, en fallback) — casi sin uso real
  public/                  Imágenes de campaña, fondos, stickers, fuentes de clubes
```

### Rutas del frontend (`App.jsx`)
| Ruta | Componente | Uso |
|---|---|---|
| `/` | catálogo (Bienvenido + FilterBar + grid de ProductCard + paginación) | público |
| `/producto/:id` | `ProductDetailWrapper` → `ProductScreen` | público |
| `/history` | `HistoryPage` | admin |
| `/comisiones` | `ComisionesPage` | admin |
| `/guias` | `GuiasPage` (+ `GuiasCorreos`) | admin |
| `/tienda` | `TiendaPage` (POS) | rol `tienda` / admin |
| `/admin` | `PedidosPage` (pedidos por encargo) | cualquier usuario logueado |

Filtros del catálogo se sincronizan con la URL: `?q=&type=&sizes=S,M`. Si hay filtros en la URL se salta la intro.

## Dominio

- **Producto** (`api/models/Product.js`): `name`, `price`, `discountPrice` (oferta si `>0` y `< price`), `type` (categoría), `imageSrc` + `images[]` (Cloudinary `{public_id,url}`), flags `isPopular`, `hidden`, `isMundial2026`, `isTemporada2627`, `isNumerable` + `teamFont` (`barca|madrid|boca|river|none`) + `dorsalOptions[]` (nombre/número/cantidad/imagen), `lockedBy/lockedAt` (candado de edición).
- **Inventario en 3 ubicaciones**, cada una objeto `{ talla: cantidad }`:
  - `tienda` → tienda física
  - `stock` → "bodega1"/"tienda1"
  - `bodega` → "bodega2"/"tienda2"
  - El parámetro `storeView` de `GET /api/products` filtra por ubicación.
- **Tallas**: adulto `S M L XL XXL 3XL 4XL`; niño `16–28` (pares); balón `3 4 5`; llavero y LEGO `U`. Deben coincidir entre `Product.js`, `productRoutes.js` y `frontend/src/utils/tallaPorTipo.js`.
- **Categorías** (`type`): Player, Fan, Mujer, Nacional, Abrigos, Retro, Niño, F1, NBA, MLB, NFL, Balón, Llaveros, LEGO (Llaveros y LEGO van por unidad, talla `U`; en Alegra LEGO busca un producto "LEGO"). Filtros virtuales: `Ofertas`, `Populares`, `Mundial 2026`, `Temp 26-27`, `Nuevo` (solo ordena). `filterType` admite **varios tipos separados por coma** (`?type=Player,Fan,Temp 26-27`): las categorías reales se combinan con O entre sí y las etiquetas especiales (`Ofertas`, `Populares`, `Mundial 2026`, `Temp 26-27`) con Y (`Player + Temp 26-27` = Player de la 26-27); ver `parseTypes`/`matchesTypes` en `App.jsx`. El filtrado real se hace en el cliente sobre el catálogo completo (`allMatchingProducts`); al backend solo se manda `type` cuando hay uno.
- **Precios**: enteros (se truncan en `pre('validate')`). Formato en UI: `₡{Number(x).toLocaleString("de-DE")}` → `₡25.000`.
- **Impresiones (dorsales)** (`utils/dorsales.js`): la Player y la Fan de un equipo tienen el **mismo nombre** y comparten impresiones. Al rebajar camisetas numerables, el modal de venta pide una impresión **por camiseta** (`purchasedDorsals[]`); el backend rebaja en el producto y en sus hermanos (mismo nombre, sin tildes/mayúsculas) solo si queda > 0, y guarda lo rebajado en `History.dorsalRefundData.descontados`. Anular (`/api/sales/anular`, y el respaldo `/api/products/anular`) devuelve exactamente eso; ventas viejas sin ese dato se devuelven leyendo "Dorsal Impreso:" del texto. **Editar a mano** las impresiones (cantidad, nuevas, quitadas) también se copia a la hermana (`cambiosManuales` + `sincronizarManualEnHermanos`): el editor manda `dorsalOptionsBase` (como estaban al abrirlo) y solo se copia lo que cambió; lo no tocado conserva la cantidad actual de la BD (un editor abierto hace rato no pisa ventas). Queda en el historial. **Si la hermana no era numerable** (o no tenía impresiones), `emparejarImpresiones` se las activa con la misma lista, cantidades y `teamFont`: al editar la que sí tiene (`soloDar`, nunca al revés para no revivir impresiones quitadas a propósito) y al crear un producto (en las dos direcciones). **En la Tienda (POS)** también: si la camiseta es numerable, al agregarla sale un selector de impresión por camiseta; viaja en `venta.dorsales` y se rebaja al **emitir** (`ajustarStockPorUbicacion` en `tiendaRoutes.js`, mismo producto + hermano), guardando lo rebajado en `venta.dorsalesDescontados` (y en `History.dorsalRefundData`); `DELETE /api/tienda/:id` lo devuelve.
- **Ventas**: se registran vía `PUT /api/products/:id` (descuenta stock, guarda `History`, actualiza `popularCountHistory`). Anulación devuelve stock. Toda modificación de stock emite `io.emit('productoActualizado', product)` y `App.jsx` actualiza la lista en vivo.
- **Buscador de la Tienda**: con 2+ letras, "Buscar en todas las ventas" consulta `GET /api/tienda/buscar?q=` (todas las `TiendaFactura`, no solo el día/mes; cliente, cédula, teléfono, consecutivo, camiseta, vendedor, método, fecha; cada palabra debe aparecer; máx. 300 más recientes) + las pendientes del dispositivo.
- **Crear o eliminar productos jamás cuenta como venta/comisión**: en `ComisionesPage` (`ventasFiltradas`) los registros `creó/eliminó/ajustó/actualizó/editó` se descartan siempre, y un registro sin prendas movidas (`unidadesReales` = 0) no cuenta (el `totalUnidades || 1` de `parseSaleDetails` es solo para mostrar).
- **Llaveros no comisionan** en ningún lado: `utils/comisionable.js` (`esLlavero`/`esComisionable`) los saca de `ComisionesPage` (ranking, tabla, totales, reportes) y del conteo de prendas de la Tienda.
- **Facturación**: `TiendaFactura` guarda método de pago (`Efectivo | Datáfono | SINPE | Mixto`), montos desglosados y `historyIds` ya facturados. Emisión `hacienda` (Alegra) o `interno`.
- **Pedidos por encargo** (`api/models/Pedido.js`, `routes/pedidosRoutes.js`, `components/PedidosPage.jsx`): los registran los empleados en `/admin` (clientes de WhatsApp). Número consecutivo (colección `contadors`), cliente, `items[]` (camiseta escrita a mano en `equipo` + **foto obligatoria** (1–2, frente/espalda): el navegador la achica a WebP 1000px, se manda como `data:image` en `fotos` y el backend la sube a Cloudinary `products/pedidos`; al quitarla, editar, borrar el pedido o en la limpieza automática se borra con `destroyIfUnused`. Pedidos viejos pueden traer `producto` + copia de las fotos del catálogo, versión, talla, `manga` (`Corta|Larga`), nombre, dorsal, parche en texto libre y/o `fotoParche` (1 foto opcional, misma subida/limpieza que `fotos`; usar `fotosDeItems` para juntar todas), cantidad, precio, `raspa` (descuento del jefe por camisa, no por pedido: `0|10|15|20|30|100`, 100 = regalada; el total ya la descuenta con `precioItemDe` y el mensaje de WhatsApp le pide al cliente entregar las raspas (una por camisa) al mensajero)). Reglas de la hoja de Johanna (Excel e imagen): manga larga → talla `"M LONG SLEEVE"` en amarillo; Fan con nombre/número → número y nombre en amarillo; parche con foto → foto en la columna Patches, `adelanto` (sin método de pago ni costo de proveedor en el formulario), `abonos[]` (pagos posteriores: `POST/DELETE /api/pedidos/:id/abonos`; **pendiente = total − adelanto − abonos**, usar siempre `saldoDe`/`pagadoDe` de `models/Pedido.js` o `utils/pedidosPago.js`, nunca `total − adelanto`), `estado`, `avisado`, `historialEstados`. **No tocan stock.** Flujo semanal: **revisión** `Nuevo` ("Por revisar": lo edita quien lo registró o Johanna) → Johanna "Mandar a confirmar" → `Por confirmar` (al empleado que lo registró le sale en "Mis por confirmar": manda la imagen al cliente; si lo edita vuelve a `Nuevo`) → "Cliente confirmó" → `Confirmado` (solo Johanna/súper lo editan; Johanna puede devolverlo a `Nuevo`). Transiciones en `PUT /:id/estado` (`PASOS_REVISION`). **Al cerrar solo entran los `Confirmado`**; los demás quedan para el próximo → el viernes el súper admin o Johanna (`PEDIDOS_CIERRE_USUARIOS` o rol `cerrar_pedidos`) cierran la semana y se crea un `PedidoLote` #N (`POST /api/pedidos/lotes/cerrar`) → `Pedido` (ya no editable) → "Ya llegó" en el lote (`PUT /lotes/:id/llego`) → `Llegó` → botón de WhatsApp por cliente → `Avisado` → `Completado`. **La dirección no se pide al registrar**: cuando ya llegó, el botón "Guía" (`GuiaPedidoModal.jsx`) jala nombre/teléfono/camisetas/saldo, se escoge Correos o Mensajero, genera la guía con los mismos endpoints de `/guias` (`POST /api/guias` o `/api/correos/generar-guia`, así queda en esas listas), descarga el PDF (`utils/guiasPdf.js`, compartido con `GuiasPage`/`GuiasCorreos`) y anota el número en el pedido (`PUT /api/pedidos/:id/guia` → campo `guia`, columna "Guia" del Excel). La API de Correos no responde desde local (solo desde Render). **Imagen para el cliente** (`utils/pedidoImagen.js`): botón en el detalle que dibuja en `<canvas>` el pedido con las columnas de la hoja (reemplaza la captura del Excel que hacía Johanna); en celular abre compartir (WhatsApp), en compu la copia al portapapeles o la descarga. Excel lo genera el backend con `exceljs` (mismas columnas que la hoja del admin). Borrado automático: `utils/pedidosLimpieza.js` elimina los `Completado` con `cerradoAt` de hace más de `PEDIDOS_RETENCION_DIAS` (60). `cloudinaryCleanup` y `cloudinary:orphans` también revisan las fotos de los pedidos.
- **Contrapedidos de comisiones** (`api/models/Contrapedido.js`, `routes/comisionesRoutes.js`): cantidades por vendedor, mes (`YYYY-MM`) y semana (`semanas[4|5]`), en la BD para que todos los dispositivos vean lo mismo. `GET/PUT /api/comisiones/contrapedidos` (editar: súper usuario o `CONTRAPEDIDOS_USUARIOS`, por defecto Johanna). Antes vivían en `localStorage.chemasport_contrapedidos_mes`: al abrir Comisiones, quien puede editar sube eso con `POST /contrapedidos/importar` (solo agrega lo que falta, no pisa) y lo borra del dispositivo.
- **Tienda online** (`models/OrdenWeb.js`, `routes/checkoutRoutes.js`, `utils/ordenesWeb.js`, panel `/ventas-web`): carrito → checkout → Tilopay. **Apartado** (`models/Reserva.js`, `utils/reservas.js`, `cart/CartContext.jsx`): **el carrito solo no aparta nada** (puede tener camisetas de hace días; si se agotaron sale "Se agotó" con el stock en vivo). Al **entrar al checkout** `apartarCarrito()` → `POST /api/checkout/apartar` revisa que haya de todo (stock − apartado por otros); si falta algo devuelve `faltantes[]` y el checkout dice cuáles y no deja pagar; si hay de todo aparta el carrito entero (por `carritoId` del navegador) con un solo reloj: 10 min + 2 por camiseta extra (tope 30). Se vuelve a llamar cada vez que cambia el carrito. Otros clientes ven esa talla con una menos (`GET /api/checkout/apartadas` + socket `apartadasActualizadas`); al vencer las camisetas siguen en el carrito pero ya no apartadas ("Apartar de nuevo"). El reloj solo se ve en el checkout. "Pedir por WhatsApp" (carrito o checkout) vacía el carrito y suelta los apartados, sin tocar el stock. El inventario real **no** se toca hasta el pago; al tocar "Pagar" las reservas se alargan 20 min amarradas a la orden y se borran al rebajar el stock. El POS de la tienda física no ve las reservas. Al pagar, todo solo: stock → factura (casilla del checkout `facturaElectronica`: marcada = tiquete electrónico Hacienda, sin marcar = interno) → **guía automática** (`generarGuiaOrden`: Correos real vía `registrarGuiaCorreos` de `correosRoutes.js` + PDF con pdfkit `utils/guiaPdfCorreos.js` al correo del cliente; mensajero → `Guia` de `/guias` + correo con el número). Pagos de prueba (Tilopay Test) hacen todo igual que uno real (decisión del dueño): factura y guía real de Correos; si era solo prueba, anularlas a mano. El panel reimprime la guía con `guia.datos`. **Mensajero**: en el checkout el cliente escoge el día de entrega entre los días del mensajero (martes a sábado, desde el primero posible según el corte de las 3 pm; `diasMensajero` en `utils/fechasEnvio.js`, copia en front y back); se guarda en `orden.entrega.fechaEntrega` y la guía sale con ese día tal cual (`planConEntrega`). Las guías de mensajero de ventas web llevan siempre `meterRaspa: 'Sí'`. El panel `/ventas-web` lo ven el súper usuario y el perfil tienda (`requireVentasWeb`); borrar órdenes es solo del súper usuario. El panel tiene solo **Pagadas** y **Sin pagar** (pendientes + rechazadas); cada sin pagar dice qué pasó (`quePaso`: rechazada por Tilopay, pagando ahora, no terminó, o pedido por WhatsApp). "Coordinar por WhatsApp" en el checkout registra la orden con `metodoPago: 'whatsapp'` (`POST /api/checkout/whatsapp`, `armarPedido` con `estricto: false`): no toca stock ni Tilopay y la revisión automática de pagos la ignora. **Alistado**: en las órdenes pagadas cada camiseta tiene un check "ya la alisté" (`items[].alistado = { por, at }`, `POST /admin/ordenes/:id/alistar { index, listo }`); la tarjeta muestra "Alistando n/N" o "Alistada". La lista va de 10 en 10 (paginada en el servidor: `page`, `paginas`, `total`) y los totales de arriba son del mes que se escoja con las flechas (`?mes=YYYY-MM`, por defecto el actual; meses pasados sí, futuros no; el rango "Mes" de la lista sigue ese mes; con Hoy / 7 días / Todo los totales son de ese rango, `totales=rango`). Al cambiar de mes arrancan en 0, aunque el panel esté abierto. La tarjeta de la orden queda **verde solo cuando todas sus camisetas están alistadas** (pagada sin alistar = borde negro). **Copiar historial**: botón en la orden pagada que copia el mismo texto que "Copiar" de `/history` (`GET /admin/ordenes/:id/historial` trae los `History` de `stock.movimientos[].historyId`; el formato vive en `utils/historialCopia.js`, compartido con `HistoryPage`). La venta sigue quedando en el historial normal.
- **Validación de SINPEs** (`/sinpes`, `SinpesPage.jsx` estilos `sp-*`; `models/Sinpe.js`, `routes/sinpesRoutes.js`, `utils/sinpesCorreo.js`): los correos "SINPEMOVIL - Notificación de transacción realizada" de BCR llegan **directo** (configurado en el BCR, dic-2026) a **guiaschemasporter@gmail.com** y el backend los lee por **IMAP** (`imapflow` + `mailparser`) con contraseña de aplicación: `SINPES_GMAIL_USER`, `SINPES_GMAIL_PASS`. Busca los de `bancobcr.com` en "Todos" (All Mail), así no depende de filtros ni etiquetas (ese Gmail tiene igual la etiqueta `sinpes`); opcional `SINPES_GMAIL_CARPETA` para leer solo una etiqueta. (Antes llegaban a Outlook y se reenviaban, pero Outlook cortaba el reenvío; Outlook.com no deja IMAP con contraseña y Azure no deja registrar apps a cuentas personales.) Revisa cada 3 min + al abrir la página/cada minuto con ella abierta; estado en `SinpesEstado`. Guarda por `referencia` (única, nunca pisa). **Anti-falsos** (`verificarRemitenteBcr`): solo guarda si el From es exactamente de `bancobcr.com` (o subdominio; `SINPES_DOMINIOS` para cambiarlo) **y** el primer `Authentication-Results` (el de `mx.google.com`; los de más abajo los pudo escribir el remitente) trae `dmarc=pass` o `dkim=pass` de BCR; corre siempre, también con `SINPES_GMAIL_CARPETA`. Los descartados van al log (`🚨`) y el último sale como aviso rojo en `/sinpes` por 2 días (`SinpesEstado.ultimoRechazo`). Cada SINPE leído lleva `verificado: true`; los que no tienen el campo (código viejo) se releen de Gmail y se reemplazan; los recuperados a mano llevan `verificado: false` y no se tocan. ⚠️ El 8-dic-2026 esa migración borró 131 SINPE reenviados desde Outlook que no estaban en este Gmail. **Solo guarda los últimos 8 días** (`SINPES_RETENCION_DIAS`): `borrarViejos()` los borra en cada lectura y la lectura de Gmail no va más atrás de ese límite (no los revive). Sin totales ni "usado": cada fila trae un check verde automático "Llegó" (si está en la lista, el pago llegó). Lo ven todos los usuarios logueados (menú y API). **Rol `solo_sinpes`** ("Solo Validación de SINPEs" en Nuevo usuario, excluyente con los demás permisos): ese usuario solo ve esa opción en el menú, las demás páginas admin lo mandan a `/sinpes` (`soloSinpesFuera` en `App.jsx`) y en el backend un middleware de `server.js` le responde 403 a todo salvo `/api/sinpes`, login y el catálogo (como público).
- **Fechas**: se guardan como strings `fechaYMD` (`YYYY-MM-DD`) para filtrar por día, más una fecha formateada legible. Zona horaria Costa Rica.

## Auth y roles

- **Login** (`POST /api/auth/login`): devuelve `{ token, username, roles, isSuperUser }`. JWT firmado con `JWT_SECRET`, vence a los 30 días. Límite: 10 intentos / 15 min por IP. Mensaje de error único ("Usuario o contraseña incorrectos").
- **Frontend**: el usuario (con `token`) vive en `localStorage.user`. `src/authFetch.js` intercepta `window.fetch` y agrega `Authorization: Bearer` a toda petición al backend; si responde 401 con token, dispara `auth:expired` y `App` cierra sesión. Sesiones viejas sin token se borran al cargar. Socket.io manda `auth: { token }`. `VITE_API_OVERRIDE` (solo pruebas) redirige a otro backend; **no** usar `VITE_API_URL`, que ya existe en `.env` con `/api` al final.
- **Backend**: `middleware/attachUser.js` valida el JWT → `req.user = { id, name, roles, isSuperUser }`. `middleware/auth.js`: `requireAuth`, `requireRole(...)` (súper usuario siempre pasa), `requireSuper`, `canSeeHidden`, `rateLimit`, `escapeRegex`. **Los headers `x-super`/`x-admin`/`x-roles` ya no dan permisos** (el frontend todavía los manda; se ignoran). `x-user`/`sellerName` solo sirven para atribuir nombre en el historial.
- **Permisos por ruta** (mismos que exige la UI):
  - Públicas: `GET /api/products`, `GET /api/products/:id` (ocultos → 404 sin permiso), `POST /api/auth/login`, health/ping.
  - Sesión: historial (GET), comisiones, `/api/pedidos/*` (borrar pedido: súper usuario cualquiera; el colaborador solo los suyos en `Nuevo`), anular ventas, `/api/tienda/*`, `/api/alegra/*`, `/api/guias/*`, `/api/correos/*`, export PDF.
  - `edit`: PUT / lock / unlock producto · `add`: crear producto, registrar usuario · `delete`: eliminar producto · `view_users`: listar/borrar usuarios (no a sí mismo ni a súper usuarios) · súper usuario: `DELETE /api/history`.
- **Socket.io**: con token válido → sala `admins` (objeto completo); público → versión sin `_lastEditMeta`/`lockedBy` (`utils/realtime.js`, usar siempre `emitProductUpdate(io, obj)`).
- Roles usados: `add`, `edit`, `delete`, `history`, `ver_ocultos`, `view_users`, `tienda`.
- Para agregar una ruta nueva: **siempre** ponerle `requireAuth`/`requireRole` salvo que sea catálogo público.

## Estilos — LEER ANTES DE TOCAR CSS

**Tailwind que realmente se aplica: v2.2.19 por CDN** (`frontend/index.html`). Tailwind v4 está instalado y hay `tailwind.config.js`, pero **no hay PostCSS ni plugin de Vite**, así que `@tailwind base/components/utilities` de `index.css` salen sin compilar. Consecuencias:
- Clases de v3+/JIT **no funcionan**: arbitrarias (`text-[#0f2d5c]`, `min-w-[40px]`, `rounded-[24px]`, `tracking-[0.2em]`, `text-[10px]`), paletas `zinc`, `emerald`, `amber`, `slate`, `neutral`, opacidad con barra (`bg-white/95`, `bg-black/80`), `animate-in slide-in-from-right`, `z-48`, `size-*`, etc. Muchas aparecen en el código y se ignoran silenciosamente.
- **Capa de compatibilidad** `src/tailwind-compat.css` (GENERADO, no editar): `frontend/scripts/gen-tailwind-compat.mjs` recorre los `.jsx` y genera CSS para las clases v3 que faltan, **solo estéticas**: paletas v3 (`zinc`, `emerald`, `amber`, …), colores con `/NN`, `bg-[#hex]`, `text-[Npx]`, `tracking-[..]`, `leading-[..]`, `rounded-[..]`, `border-[Npx]`, con variantes `sm/md/lg/xl`, `hover/focus/active/disabled/group-hover/placeholder`. No genera anchos/altos/posiciones arbitrarios (siguen sin aplicar). Se regenera solo en `predev`/`prebuild`, o con `npm run compat:css`. Se importa primero en `main.jsx` para que `index.css` gane en empates.
- Para algo nuevo: preferir CSS propio en `index.css` (prefijo por componente) o clases de Tailwind 2.x; las clases v3 estéticas funcionan vía la capa de compatibilidad (correr `npm run compat:css` si se agregan clases nuevas con el dev server ya abierto). Si se migra a Tailwind compilado, revisar visualmente todo.

`index.css` también define estilos globales para `button` (fondo `#1a1a1a`, texto blanco, `hover: scale(1.05)` + borde verde `#4cc27b`, `outline` verde en focus) — cualquier `<button>` los hereda; hay que sobreescribirlos.

**Modo claro forzado**: `color-scheme: light`, fondo `#fff` y texto `#000` con `!important` en `index.html` e `index.css`. No hay dark mode.

### Paleta
Estética **monocroma blanco/negro "luxury"** con acentos puntuales.

| Uso | Color |
|---|---|
| Fondo / texto base | `#ffffff` / `#000000` |
| Superficies oscuras | `black`, `#111`, `#1a1a1a`, bordes `#222` / `#333` |
| Grises UI | gray-50…800 (y zinc en código, ver nota CDN) |
| Acento principal de marca (rojo) | `red-600` / `red-700` — página actual de paginación, cintas, CTAs de alerta |
| Verde (navegación/oferta) | `green-700` (botones paginación), `green-500` badge, gradiente oferta `#0f5132 → #2ecc71 → #7dffb3` |
| Azul (módulo guías/Correos) | `#0f2d5c` |
| Popular | `yellow-500`; etiqueta naranja/roja `#7a1600 → #ff2600` |
| Dorado (Mundial / premium) | `#FFE600`, `#F5C400`, `#D4A000`, `amber-300/400` |
| Links | `#007bff` / hover `#0056b3` |
| Focus / hover global de botones | `#4cc27b` |
| PWA | `theme_color #000000`, `background_color #ffffff` |

### Tipografía
- Base: `system-ui, Avenir, Helvetica, Arial, sans-serif`, `line-height 1.5`, antialiased.
- Lenguaje visual: **`font-black` + `uppercase` + `tracking-widest/wider`** en casi todo (títulos, badges, botones). Precios `font-black tracking-tight`. Tamaños pequeños tipo `text-[10px]`/`text-[11px]` (ojo: no aplican con el CDN).
- **Fuentes de dorsales** (`public/fonts/`), para previsualizar nombre+número en camisetas personalizables (`ProductScreen.jsx`, según `product.teamFont`):
  - `FontBarca` → `Barcelona Tipografia.ttf`
  - `FontMadrid` → `Real Madrid Tipografia.ttf`
  - `FontBoca` → `Boca Tipografia.ttf`
  - `FontRiver` → `River Tipografia.ttf`
  - **Saprissa 26/27** (`teamFont` `saprissa` / `saprissa_visita`): no hay fuente, solo el PDF de Dream Arts → el dorsal se dibuja con **imágenes** recortadas del PDF (`src/assets/saprissa/{local,visita}/*.webp`, `utils/dorsalImagenes.js`, componente `DorsalImagenes` en `ProductScreen.jsx`). Por permiso solo existen el **2, el 0 y las letras de MARIANO**; lo demás se salta.
  - Clases `.font-barca`, `.font-madrid`. Los `@font-face` de las 4 están en `index.css` y repetidos (con rutas de respaldo) en un `<style>` dentro de `ProductScreen.jsx`.
  - ⚠️ Las URLs llevan `?v=AAAAMMDD`. **Si se reemplaza una fuente con el mismo nombre, subir ese `?v=`** en `index.css` y `ProductScreen.jsx`; si no, los dispositivos que ya la tenían guardada (service worker / Cloudflare) siguen mostrando la vieja. El SW guarda `/fonts/` con `StaleWhileRevalidate` (antes era CacheFirst 1 año y la de River se quedaba pegada).

### Animaciones
Librería: **framer-motion** (`motion`, `AnimatePresence`) para modales, FilterBar y transiciones; el resto son keyframes CSS.

Globales (`index.css`):
| Clase | Efecto |
|---|---|
| `.animate-enter` + `.delay-100…400` | fade-up 40px + scale .95→1, 1.2s `cubic-bezier(0.16,1,0.3,1)` — entrada en cascada "premium" |
| `.etiqueta-oferta-verde` | badge con reflejo verde que barre (3s loop) |
| `.etiqueta-popular-naranja` | idem en naranja/rojo |
| `.etiqueta-nuevo` | `pulse-soft` latido 1→1.05, 2s |
| `.header-shine` / `.logo-shine` | barrido de brillo y glow del logo (2s, una vez) |
| `.animate-spin-slow` | rotación 10s (también la usan el sello TEMP y el spinner del login) |
| `.scrollbar-hide`, `.scroll-custom` | ocultar / estilizar scrollbar |
| `animate-sweep` (tailwind.config) | no se compila, no tiene efecto |

Por componente:
- **`WorldCupIntro.jsx`**: intro navideña "Gol navideño" (~4.9s, estilos `xi-*` en `index.css`). framer-motion: guirnalda de luces que cae con spring y parpadea (`xiTwinkle`), nieve en 3 capas parallax (`xiSnow`, random con semilla), balón SVG con gorro de Santa que cae y rebota con squash & stretch, remate hacia la cámara (scale 14) mientras el gorro sale volando, destello + anillo dorado + explosión de 30 estrellas/puntos, "CHEMA" (rojo) / "SPORT" letra por letra con spring + rotateX, badge "ER" dorado y "✦ Feliz Navidad ✦". Botón "Saltar intro" y barra de progreso. Línea de tiempo en la constante `T`. Una vez por sesión (`sessionStorage.chemasport_intro_shown`, se guarda al empezar); con reduced-motion no se muestra. `onFinished` se guarda en un ref (App lo pasa inline). `App.jsx` tiene un respaldo que la cierra a los 8s.
- **`Header.jsx`** (estilos `hd-*`): blanco fijo con blur, se compacta al hacer scroll (`is-scrolled`, >40px). Menú de categorías con auto-scroll continuo hacia la derecha (rAF, 0.5px/frame, lista duplicada ×2 para bucle infinito; la copia lleva `aria-hidden`), se pausa con hover/touch/focus y retoma a los 2s; corre aunque el sistema tenga "Reducir movimiento" (decisión del dueño: en iPhone suele venir activado); desvanecido en los bordes, arrastre con mouse, subrayado animado (framer `scaleX`), sin puntos de color; click en la activa la quita. Logo en `.hd-logo-mark` (el PNG `assets/logo.png` trae ~18% de margen transparente: se escala a 157.8% y se recorta al círculo; 46/40px móvil, 58/46px desktop). Menú lateral con framer (slide + items escalonados) renderizado con `createPortal` — el `backdrop-filter` del header recorta cualquier `position: fixed` hijo.
- **`TopBanner.jsx`**: mensajes rotativos cada 4s con fade de 500ms.
- **`ProductCard.jsx`**: estilos en `index.css` (sección "PRODUCT CARD", clases `pc-*`, mobile-first con breakpoint 640px). framer-motion: entrada `whileInView` escalonada por columna (`(i % 4) * 0.07`), hover `y: -6` con spring, badges con `staggerChildren`, sello y sticker NEW con pop-in spring; respeta `useReducedMotion`. CSS: zoom de imagen, `swapContinuo` + `dot1Sync/dot2Sync` (alternar imágenes), sello SVG "TEMPORADA 26/27" con anillo de texto girando (`spin-slow` 14s), flecha que rota 45°, borde gris→negro. Badges de categoría con punto blanco (igual para todas); la oferta muestra `-X%`. Grid: `max-w-7xl`, 3 columnas en celular/tablet (cards compactas: `@media (max-width: 639px)`, sin flecha) / 4 en `lg` / 5 en `xl`; página de 21 productos con 3 columnas y 20 desde 1024px (`limit` en `App.jsx`, filas completas), imagen 1:1.15. Navidad: cinta roja/dorada, capa de nieve SVG sobre el borde superior (`pc-snowcap`) y 5 copos que caen sobre la foto solo al hover (`pc-flakes`, `pcFlake`). Ya no muestra el bloque de inventario/traspasos del súper admin (el detalle por talla está en la pantalla de producto).
- **`Bienvenido.jsx`**: hero navideño "¡Feliz Navidad!" (estilos `bv-*` en `index.css`). Fondo verde noche con luces que titilan (`Guirnalda`), nieve CSS (`Nieve`, se oculta con reduced-motion) y gorrito de Santa en la "F". **Un carrusel curvo a la vez** (interior de un cilindro: cards más altas e inclinadas hacia los bordes, dibujadas cada frame con `transform` + `clip-path: path()` sobre unidades `--u` = ancho/1440 en compu, /640 en celular). Rota `FILAS`: Temporada 26/27 → Retro → LEGO → NBA·MLB·F1 (salteado, fotos `cover`); cambia tras 1 vuelta menos `SEGUNDOS_MENOS` (7 s). Corre también con "Reducir movimiento", se arrastra con inercia y baja a 25% con el mouse encima; hover con `scale`/`translate` sueltos (no pisan el transform del JS). Click en card → categoría (+ búsqueda del equipo); el CTA usa la categoría de la colección activa (`NBA,MLB,F1` multi-tipo). Imágenes en `src/assets/bienvenido/*.webp` (convertidas desde los PNG/JXL originales de `public/Bienvenido/`; Chrome no abre `.jxl`), importadas con `import.meta.glob` para que salgan con hash. ⚠️ No servirlas desde `public/`: Cloudflare cachea los `.webp` y durante un deploy guardaba el `index.html` del fallback (fotos rotas).
- **`FilterBar.jsx`** (estilos `fb-*`): buscador con debounce de 350ms, botón "Filtros" con contador, botón "Guía de tallas" (`onOpenMedidas`) y "Ocultos" (super admin). Chips de filtros activos removibles + "Limpiar todo". Panel: bottom sheet en móvil (se cierra arrastrando la manija, `useDragControls`) y modal en desktop; categorías y tallas multi-selección que aplican en vivo; footer "Limpiar" / "Ver resultados". Escape cierra.
- **`Medidas.jsx`** (estilos `gt-*`): guía de tallas con tabs (las de la categoría actual primero, pill animada con `layoutId`), una tabla a la vez con transición, botón ampliar, bloque "¿Cómo medir?" en 3 pasos y CTA a WhatsApp. Siempre montado en `App.jsx` (prop `open`) para que la animación de salida funcione.
- **`ProductScreen.jsx`** (estilos `ps-*`): galería con miniaturas, flechas y swipe (framer `drag="x"`), columna de info sticky en desktop, chips de dorsal (reemplazan el `<select>`, usan el mismo `handleDorsalSelectChange`), tallas como botones, CTA de WhatsApp verde con "shake" si falta talla y pulso cuando está listo, bloque de confianza (envíos/pagos/WhatsApp). ⚠️ El contenedor `relative inline-flex w-full` + `img w-full` no se toca: el dorsal (`getDorsalLayout`) está calibrado sobre él.
- **Otros (estilos en `index.css`)**: `TopBanner` (`tb-*`, barra negra, mensajes que suben con framer), `Footer` (`ft-*`, oscuro con 3 beneficios, logo, redes), `FloatingWhatsapp` (`fw-btn`, verde con pulso; en desktop muestra "¿Dudas? Escribinos"), botón admin agregar (`fab-add`), paginación (`pg-*`, blanco/negro + total de productos), estado vacío (`empty-state`).
- **Páginas admin** (`/tienda`, `/comisiones`, `/guias`, `/history`): contenedor raíz con `.adm-page` (fondo `#f4f4f5` con puntos sutiles) para que resalten las tarjetas blancas; sin `FloatingWhatsapp`. La intro solo corre en `/`.
- **Modales — `ModalShell.jsx`** (estilos `md-*` en `index.css`, sección "MODALES"): contenedor común con portal, fondo con blur, encabezado (icono + eyebrow rojo + título + subtítulo + X), cuerpo con scroll y pie fijo para los botones. En móvil es bottom sheet (sube desde abajo), en desktop es una tarjeta centrada; framer-motion con animación de salida (Escape, fondo y X llaman `close` y `onClose` corre al terminar). `children`/`footer` pueden ser funciones que reciben `close`. `dismissible={false}` obliga a elegir una opción. Piezas de formulario: `md-field/md-label/md-input` (`is-sm`, `is-money`, `is-green`), `md-affix` (₡ o botón), `md-switch` + `md-track` (color con `--on`), `md-seg` (color con `--seg`), `md-section` (`is-blue`), `md-btn` (`is-primary/is-success/is-ghost/is-flat`), `md-chip`, `md-user`. Lo usan Login, Agregar producto, Nuevo usuario, Usuarios, la venta de `ProductAdminEditor` y la facturación de `ComisionesPage`. `Medidas` tiene su propio diseño (`gt-*`). `LoadingOverlay` usa `md-loading`.
- Spinners: `animate-spin` con `border-t-black`.

## Integraciones y variables de entorno

`api/.env` (no versionado; plantilla en `api/.env.example`): `MONGO_URI`, `PORT`, `JWT_SECRET`, `CLOUDINARY_*`, `ALEGRA_EMAIL`, `ALEGRA_TOKEN`, `CCR_*`, `PEDIDOS_RETENCION_DIAS` (opcional, 60), `PEDIDOS_CIERRE_USUARIOS` (opcional, `johanna,johana`), `CONTRAPEDIDOS_USUARIOS` (opcional, `johanna,johana`), `ALEGRA_COPIA_CORREO` (opcional, `chemasport__er@outlook.com`: recibe la copia de cada factura —Tienda, `/api/alegra` y ventas web— por **nuestro SMTP** con el PDF adjunto (`utils/copiaFactura.js`), no por Alegra: lo que Alegra manda a esa misma cuenta de Outlook, Outlook lo bota en silencio aunque Alegra responda 200; al cliente se la sigue mandando Alegra; la Tienda trata `cliente@chemasporter.com` como "sin correo" y manda la factura solo ahí, sin rebotes). `server.js` carga dotenv con `import 'dotenv/config'` como **primer import** (las rutas leen `process.env` al importarse). Sin `JWT_SECRET` nadie puede iniciar sesión; sin `ALEGRA_*` no funciona la facturación (ambos avisan en el log al arrancar).

- **Cloudinary**: imágenes de productos. **El costo es ~96% ancho de banda** (nov-2026: 248 GB/mes, 2,3 M impresiones; almacenamiento 8 GB, transformaciones despreciables). Reglas para no inflarlo:
  - Nunca mostrar una URL de Cloudinary sin transformar: siempre `f_auto,q_auto:eco` + ancho fijo (cards `w_480,h_552` en `ProductCard.cldUrl`; producto `c_limit,w_1000` y miniaturas `w_160` en `ProductScreen.transformCloudinary`; Tienda `cldThumb` 96px).
  - **No usar `dpr_auto`** (genera imágenes de 2–3× el ancho en celulares).
  - La 2da foto de cada card se monta solo tras el primer hover (`wantsAlt`).
  - El service worker guarda Cloudinary con `CacheFirst` (30 días, 400 entradas).
  - Subida: `UPLOAD_LIMIT` (`api/config/cloudinary.js`) achica toda imagen a máx. 1400px / `q_auto:good` antes de guardarla; `AddProductModal` y `ProductAdminEditor` además comprimen en el navegador (WebP 1000px, 0.75).
  - Limpieza: `api/utils/cloudinaryCleanup.js` → al editar se borran las fotos/dorsales reemplazados y al eliminar un producto sus fotos + dorsales, **solo si ningún otro producto ni `TiendaFactura.ventas.imagen` las referencia**. Si un PUT deja al producto sin fotos, no se borra nada.
  - Huérfanas: `npm run cloudinary:orphans` (en `api/`) genera reporte en `api/scripts/output/` (gitignored); borrar requiere `--delete --yes` y solo toca carpetas `products*`. Nov-2026: 1.860 originales (5,3 GB, ~2,8 MB c/u por subidas sin comprimir), 137 huérfanas (261 MB). El panel muestra ~30k "Images" porque cuenta las versiones derivadas.
- **Alegra**: facturación electrónica (`ALEGRA_EMAIL`/`ALEGRA_TOKEN` desde el entorno).
- **Correos de Costa Rica**: token cacheado en memoria, catálogos geográficos cacheados.
- **Caché del catálogo** (`utils/catalogoCache.js`): `GET /api/products` público (sin `canSeeHidden`) se sirve de memoria, misma respuesta; se borra en cada escritura de `Product` (hooks al final de `models/Product.js`) y vence a los 30 s. El personal siempre consulta en vivo. Si se escribe productos sin Mongoose (`Product.collection…`), llamar `invalidarCatalogo()`.
- **socket.io**: evento único `productoActualizado`.
- **PWA**: `registerType: autoUpdate`, `injectRegister: null`, `skipWaiting`/`clientsClaim`. Registro único en `src/registerSW.js` vía `virtual:pwa-register` (solo en producción): al haber deploy nuevo la página se recarga sola una vez; busca actualizaciones cada hora y al volver la pestaña a primer plano. En Render, `/*` debe ir con `Cache-Control: no-cache` (si no, `sw.js`/`index.html` quedan cacheados y los deploys tardan en verse). `/api/products` es `NetworkFirst` (timeout 3s, 5 min).
- Front: `react-hot-toast` y `react-toastify` (ambos montados), `react-icons` (Fa*) y `lucide-react`, `jspdf`+`html2canvas` en guías.
- WhatsApp de la tienda: `wa.me/50660369857`.

## Convenciones

- Componentes funcionales en `.jsx`, un componente grande por pantalla, estado local con hooks; no hay store global ni capa de servicios.
- Comentarios y nombres en español, con emojis de marcador (`🔥`, `👈`) — mantener el estilo existente al editar.
- Backend: rutas con try/catch y `res.status(500).json({ error: '...' })`; registrar cambios relevantes en `History`; emitir `productoActualizado` al tocar stock.
- Mobile-first: casi todo usa variantes `sm:`; probar siempre en ancho de móvil.
- Commits actuales usan "LISTO"; preferir mensajes descriptivos.

## Deuda técnica conocida (para priorizar mejoras)

1. ~~Seguridad crítica~~ (corregido nov-2026: JWT + permisos por ruta, secretos a env, helmet, rate limit, regex escapadas, límites de tamaño, `npm audit` en 0). Pendiente operativo: rotar el token de Alegra (estuvo en el historial de git) y las contraseñas débiles de usuarios.
2. **Tailwind**: configurar compilación real (v4 con `@tailwindcss/vite`) y quitar el CDN 2.2.19; muchas clases hoy no aplican.
3. ~~Fuente Barcelona con ruta rota~~ (corregido; `index.css` ya declara las 4 fuentes de dorsal).
4. **API base duplicada** en ~13 archivos; centralizar en `src/api.js` + `VITE_API_URL`.
5. **Búsqueda**: en `GET /api/products`, `Temp 26-27` usa `$or` y el filtro de tallas/`storeView` lo sobrescribe.
6. **Bundle** JS ~1.25 MB sin code-splitting: lazy-load de `TiendaPage`, `ComisionesPage`, `GuiasPage`, `HistoryPage`, `jspdf`.
7. Componentes gigantes (`TiendaPage` 2.1k líneas, `ComisionesPage` 1.8k, `GuiasPage`/`GuiasCorreos` 1.2k) y lógica de Alegra duplicada entre `alegraRoutes` y `tiendaRoutes`.
8. Varios: dos librerías de toasts, `.DS_Store` versionado, i18n con contenido placeholder (`DroppingCR`), componentes sin uso: `ProductModal.jsx` y `UserDropDown.jsx`.
