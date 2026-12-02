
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

Desde **Acceso Funcionarios > Correos a acudientes** se puede enviar un correo de prueba y preparar campañas para inscripciones de continuidad con correo válido. Preparar una campaña no envía correos: un funcionario debe autorizar cada lote de hasta cinco envíos desde el panel. Los comprobantes se envían individualmente como PDF adjunto al acudiente de cada registro. Cada entrega aceptada se registra por tipo de campaña, inscripción y email; al lanzar de nuevo la misma campaña, los destinatarios con una entrega confirmada se omiten. Si el proceso se interrumpe cuando el resultado del envío no se puede confirmar, también se omite ese destinatario en nuevos envíos para evitar duplicados, y se indica que debe verificarse manualmente. Al finalizar, la pantalla muestra los destinatarios fallidos y permite descargar un reporte CSV con el correo, el motivo y la fecha del fallo. Las campañas anteriores a esta función no guardaron el motivo. El transporte SMTP reutiliza una conexión para evitar autenticaciones repetidas; si Gmail devuelve un límite temporal de autenticación, la campaña se pausa 15 minutos sin marcar como fallido al destinatario en curso y se puede reanudar después. Revise primero la prueba y tenga en cuenta los límites de envío de Gmail.

Las direcciones que devuelven un rechazo permanente de destinatario por SMTP se bloquean automáticamente. Los avisos diferidos de Gmail (“Mail Delivery Subsystem”) llegan después de que SMTP acepta el mensaje y no son visibles para la aplicación; agregue esas direcciones en **Bloquear correos con error de entrega** desde el panel. Las direcciones bloqueadas se excluyen de campañas, correos de prueba y códigos de edición hasta que un funcionario las quite de la lista.

## Desarrollo local

1. Ejecute `npm install`.
2. Configure las variables anteriores en `.env` (puede tomar `.env.example` como referencia).
3. Ejecute `npm run dev`.
