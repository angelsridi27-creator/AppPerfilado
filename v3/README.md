# Perfilado de Cadenas de Aisladores — v3

Versión actual: **3.4.0** (carga paso a paso; usuarios del Portal de Mantenimiento; diseño "Esquema de la cadena": tema oscuro azul petróleo y las lecturas se cargan sobre el dibujo de la cadena de aisladores).

Las lecturas del perfilador son **adimensionales** (sin unidad). `UMBRAL_BAJO` en `config.js` (hoy `null`) define desde qué valor un aislador se pinta en naranja como "bajo"; mientras sea `null` no se marca ninguno.

- **App:** https://angelsridi27-creator.github.io/AppPerfilado/v3/
- **Planilla:** `App_Perfilado_v3` (Drive de angelsridi27@gmail.com)
- **Backend:** script vinculado a la planilla, proyecto "Perfilado v3 - Backend". El código vive en el repositorio privado **apps-script-epec**, carpeta `Perfilado/`: cada cambio en `main` se publica solo (GitHub Actions → workflow *Perfilado*). No editar en script.google.com.

## Usuarios y contraseñas (desde la 3.3.0)
- Se entra con el **mismo usuario y contraseña del Portal de Mantenimiento** (Firebase, proyecto real `ot-cuadrillas`).
- Quién puede usar la app se maneja en el portal: **Usuarios → columna "Perfilado"** (No / Habilitado). Lo ve y lo cambia quien tenga la sección Usuarios. El administrador entra siempre.
- Contraseña nueva, desactivar o eliminar a alguien: también desde el portal, como con cualquier usuario. Un cambio tarda hasta 5 minutos en notarse en la app; si se cambia la contraseña, la app pide ingresar de nuevo.
- Las empresas privadas (rol Empresa) no pueden usarla.
- La hoja `Usuarios` de la planilla ya no se usa (queda oculta si existía).
- Cómo valida el servidor: la app manda el token de sesión de Firebase; el script lee con ese token el perfil del usuario en la base del portal (Firebase rechaza tokens vencidos o inventados) y revisa `activo` y `perfilado`.
- Si algún día se activa la verificación obligatoria de **App Check** en Firestore del portal, hay que revisar este mecanismo (la lectura del perfil la hace el script sin App Check).

## Qué cambia respecto de la v2

| Tema | v2 | v3 |
|---|---|---|
| Acceso | URL abierta, cualquiera puede escribir | Usuario y contraseña del portal; acceso habilitado uno por uno desde el portal |
| Validación | Solo en el teléfono | En el servidor: línea, división, responsable y tipo deben existir en los catálogos; valores numéricos entre 0 y 200; columnas según el tipo de apoyo |
| Datos guardados | Bloques con celdas combinadas por línea | Tablas planas `Registros` (1 fila por piquete) + `Lecturas` (1 fila por aislador) |
| División y jefe de trabajo | Se pedían pero no se guardaban | Se guardan |
| Cargas simultáneas | Podían pisarse | `LockService` en cada escritura |
| Duplicados | Un reintento podía duplicar el piquete | Cada piquete lleva un ID único; si llega dos veces, se guarda una sola |
| Sin señal | Cola en IndexedDB | Cola con reintentos automáticos, lista de pendientes, rechazos con opción **Corregir** |
| Formulario | Se perdía al cerrar la app | Borrador autoguardado; sugiere el siguiente piquete |
| Aisladores | 5 a 14 (el PDF se rompía con 13-14) | 5 a 14, PDF correcto en todos los casos |
| PDF | En el servidor, con hoja temporal (lento, choca si dos lo piden a la vez) | Se arma en el teléfono con jsPDF; funciona también sin señal con la última copia descargada |
| Actualizaciones | El service worker servía siempre la versión vieja | Red primero + aviso "Hay una versión nueva" |
| Seguridad web | `innerHTML` con datos | Todo con `textContent`, CSP estricta, sin librerías externas en tiempo de ejecución |
| Planilla | Textos podían interpretarse como fórmulas | Se neutralizan los textos que empiezan con `= + - @` |

## Cómo se carga un piquete (3.2.0)
1. **Cabecera**: línea, división, jefe, equipo, piquete y GPS (queda guardado para el siguiente piquete).
2. **Cadena**: tipo de apoyo, cantidad de aisladores y nombre de los lados.
3. **Lecturas**: una columna por vez (lado · fase · cara), con casilleros grandes y la curva al costado. Enter baja al aislador siguiente y, al final de la columna, pasa a la próxima.
4. **Revisar**: resumen, tablas completas, curvas y observaciones → **Guardar piquete N**. Después vuelve al paso 1 con el piquete siguiente sugerido.

## Planilla `App_Perfilado_v3`

| Hoja | Para qué |
|---|---|
| `Registros` | Un piquete por fila. `Estado` = `ACTIVO` / `ANULADO` (anular en vez de borrar). `Origen` = `APP` o `V2` (importado). |
| `Lecturas` | Un aislador por fila, 12 columnas `A_F1_EXT` … `B_F3_INT`, unidas a `Registros` por `ID`. |
| `Lineas` | Catálogo de líneas (casilla `Activa`). |
| `Responsables` | División + jefe de trabajo (casilla `Activo`). |
| `TiposApoyo` | Tipo, modo de matriz (`SS`, `SD_RS`, `RD`) y si exige nombrar los lados. |
| `Log` (oculta) | Errores e intentos de ingreso fallidos. |

Menú **⚡ Perfilado v3** en la planilla:
- **Configurar planilla**: crea lo que falte (se puede correr de nuevo sin perder datos).
- **Importar perfilados de la planilla vieja (v2)**: lee `App_Perfilado` sin modificarla; no duplica lo ya importado.
- **Limpiar caché**: después de editar catálogos, para que se vea al instante (si no, se actualiza solo en ≤10 min).

Si una medición se cargó mal: cambiar su `Estado` a `ANULADO`. El reporte toma, por cada piquete, la última medición activa.

## Agregar un usuario
Desde el portal: Usuarios → crear el usuario (si no existe) → en la columna **Perfilado** tocar "No" para que pase a "Habilitado".

## Publicar cambios
- **App:** editar archivos en `v3/`, subir `VERSION` en `config.js` **y** en `sw.js` (si no, los teléfonos no se enteran).
- **Backend:** editar `Perfilado/Codigo.gs` en el repositorio **apps-script-epec** y subirlo a `main`: GitHub Actions lo sube al script y publica una versión nueva con la misma URL `/exec`.

## API (POST, cuerpo JSON en texto plano)
`yo {token}` · `catalogos {token}` · `guardar {token, registro}` · `lineas {token}` · `reporte {token, linea}` · `ping`.
Respuestas `{ok:true,…}` o `{ok:false, code, message}` (`token` = token de sesión de Firebase del portal) con `code` = `AUTH` | `PERMISO` | `VALIDACION` | `NO_ENCONTRADO` | `OCUPADO` | `SERVIDOR`.
