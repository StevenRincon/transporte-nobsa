<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Transporte Escolar Nobsa 2027

Portal de inscripciones al servicio de transporte escolar del municipio de Nobsa.

## Despliegue en Vercel

1. Cree una base de datos en MongoDB Atlas y configure su usuario y acceso de red.
2. En **Vercel > Project Settings > Environment Variables**, agregue:
   - `MONGODB_URI`: cadena de conexión de Atlas.
   - `MONGODB_DB`: nombre de la base de datos (por ejemplo, `feria_robotica_nobsa`).
   - `AUTH_SECRET`: secreto aleatorio largo para firmar las sesiones.
   - `GMAIL_USER` y `GMAIL_APP_PASSWORD`: cuenta de Gmail y contraseña de aplicación para códigos de edición y comunicaciones administrativas.
   - `RESEND_FROM_EMAIL` es opcional y debe ser la cuenta Gmail o un alias autorizado. `RESEND_API_KEY` no se usa con Nodemailer/Gmail.
   - `PUBLIC_APP_URL`: URL pública del portal; se usa en los correos para enlazar al buscador de comprobantes.
3. En **Settings > Build and Deployment**, use la raíz del proyecto y seleccione **Vite** como Framework Preset.
4. Vuelva a desplegar. La función `api/index.ts` atiende `/api/*` mediante una regla explícita de reescritura y Vercel sirve el frontend desde `dist`.

La consola del navegador muestra si `/api/health` pudo leer MongoDB. Un `404` para esa ruta indica que la función no quedó incluida en el despliegue.

En la primera conexión, el servidor migra `data/database.json` si está disponible; si no, inicializa los colegios, grados, paraderos y usuarios base.

Desde **Acceso Funcionarios > Correos a acudientes** se puede enviar un correo de prueba y lanzar campañas para inscripciones de continuidad con correo válido. Los comprobantes se envían individualmente como PDF adjunto al acudiente de cada registro. Al finalizar una campaña, la pantalla muestra los destinatarios fallidos y permite descargar un reporte CSV con el correo, el motivo y la fecha del fallo. Las campañas anteriores a esta función no guardaron el motivo. Revise primero la prueba y tenga en cuenta los límites de envío de Gmail.

## Desarrollo local

1. Ejecute `npm install`.
2. Configure las variables anteriores en `.env` (puede tomar `.env.example` como referencia).
3. Ejecute `npm run dev`.
