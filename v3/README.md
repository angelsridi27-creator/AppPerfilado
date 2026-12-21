# Perfilado de Cadenas de Aisladores — v3

Versión nueva (actual: **3.2.0**, carga paso a paso), en paralelo a la v2 (la de la raíz del repo, que sigue funcionando sin cambios).

- **App:** https://angelsridi27-creator.github.io/AppPerfilado/v3/
- **Planilla:** `App_Perfilado_v3` (Drive de angelsridi27@gmail.com)
- **Backend:** script vinculado a la planilla, proyecto "Perfilado v3 - Backend" (copia en `v3/apps-script/Codigo.gs`)

## Qué cambia respecto de la v2

| Tema | v2 | v3 |
|---|---|---|
| Acceso | URL abierta, cualquiera puede escribir | Usuario y clave; token firmado (HMAC) que vence a los 30 días |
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
| `Usuarios` | Usuario, nombre, rol (`ADMIN`/`CARGA`), activo. La clave se guarda solo como hash. |
| `Log` (oculta) | Errores e intentos de ingreso fallidos. |

Menú **⚡ Perfilado v3** en la planilla:
- **Configurar planilla**: crea lo que falte (se puede correr de nuevo sin perder datos).
- **Establecer clave de usuario**: para dar de alta o cambiar la clave de alguien (primero agregar la fila en `Usuarios`).
- **Importar perfilados de la planilla vieja (v2)**: lee `App_Perfilado` sin modificarla; no duplica lo ya importado.
- **Limpiar caché**: después de editar catálogos o usuarios, para que se vea al instante (si no, se actualiza solo en ≤10 min).

Si una medición se cargó mal: cambiar su `Estado` a `ANULADO`. El reporte toma, por cada piquete, la última medición activa.

## Agregar un usuario
1. En `Usuarios`, nueva fila: usuario (minúsculas, sin espacios), nombre, rol, tildar `Activo`.
2. Menú **⚡ Perfilado v3 → Establecer clave de usuario**.
3. Para bloquear a alguien: destildar `Activo` (su sesión deja de funcionar en ≤5 min).

## Publicar cambios
- **App:** editar archivos en `v3/`, subir `VERSION` en `config.js` **y** en `sw.js` (si no, los teléfonos no se enteran).
- **Backend:** pegar `v3/apps-script/Codigo.gs` en el editor del script → Guardar → **Implementar → Administrar implementaciones → editar (lápiz) → Versión: Nueva → Implementar**. Así se mantiene la misma URL `/exec`.

## API (POST, cuerpo JSON en texto plano)
`login {usuario, clave}` · `catalogos {token}` · `guardar {token, registro}` · `lineas {token}` · `reporte {token, linea}` · `ping`.
Respuestas `{ok:true,…}` o `{ok:false, code, message}` con `code` = `AUTH` | `VALIDACION` | `NO_ENCONTRADO` | `OCUPADO` | `SERVIDOR`.
