import React, { FormEvent, useEffect, useState } from 'react';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Download,
  FileText,
  LoaderCircle,
  Mail,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';

type CampaignType = 'notice' | 'receipt';

interface CampaignFailure {
  email: string;
  reason: string;
  failedAt: string;
}

interface EmailSuppression {
  email: string;
  reason: string;
  addedAt: string;
  source: 'manual' | 'automatic';
}

interface Campaign {
  id: string;
  type: CampaignType;
  status: 'RUNNING' | 'COMPLETED';
  total: number;
  sentCount: number;
  failedCount: number;
  nextIndex: number;
  skippedCount: number;
  failures: CampaignFailure[];
  retryAfter?: number;
  suppressedCount: number;
}

interface CommunicationsSummary {
  eligibleRecipients: number;
  suppressedRecipients: number;
  suppressions: EmailSuppression[];
  mailProvider: 'gmail' | 'smtp' | null;
  activeCampaign: Campaign | null;
  latestCampaign: Campaign | null;
}

interface AdminCommunicationsProps {
  token: string;
}

export const AdminCommunications: React.FC<AdminCommunicationsProps> = ({ token }) => {
  const [summary, setSummary] = useState<CommunicationsSummary | null>(null);
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [testEmail, setTestEmail] = useState('');
  const [suppressionInput, setSuppressionInput] = useState('');
  const [testType, setTestType] = useState<CampaignType>('notice');
  const [loading, setLoading] = useState(true);
  const [sendingTest, setSendingTest] = useState(false);
  const [savingSuppressions, setSavingSuppressions] = useState(false);
  const [startingCampaign, setStartingCampaign] = useState(false);
  const [processingCampaign, setProcessingCampaign] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const fetchSummary = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/admin/communications/summary', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.status === 401 || response.status === 403) {
        window.dispatchEvent(new Event('nobsa-auth-expired'));
        throw new Error('La sesión administrativa expiró. Inicie sesión nuevamente.');
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No fue posible consultar los destinatarios.');
      setSummary(data);
      setCampaign(data.activeCampaign ?? data.latestCampaign ?? null);
    } catch (fetchError) {
      setError(fetchError instanceof Error ? fetchError.message : 'Error al cargar las comunicaciones.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSummary();
  }, [token]);

  const handleSendTest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSendingTest(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch('/api/admin/communications/test', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email: testEmail.trim(), type: testType }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No fue posible enviar el correo de prueba.');
      setMessage(data.message);
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : 'Error al enviar el correo de prueba.');
    } finally {
      setSendingTest(false);
    }
  };

  const processCampaign = async (campaignId: string) => {
    setProcessingCampaign(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(`/api/admin/communications/campaigns/${campaignId}/process`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No fue posible continuar la campaña.');
      setCampaign(data.campaign);
      if (data.completed) {
        setMessage('La campaña terminó. Revise el resumen de enviados y fallidos.');
        await fetchSummary();
      } else {
        setMessage(`Lote enviado: ${data.campaign.sentCount} correos completados. Revise el avance y haga clic para autorizar el siguiente lote.`);
      }
    } catch (processError) {
      const processErrorMessage = processError instanceof Error ? processError.message : 'Error al procesar la campaña.';
      await fetchSummary();
      setError(processErrorMessage);
    } finally {
      setProcessingCampaign(false);
    }
  };

  const handleStartCampaign = async (type: CampaignType) => {
    if (!summary || summary.eligibleRecipients === 0 || campaign?.status === 'RUNNING') return;
    const typeLabel = type === 'receipt' ? 'comprobantes PDF personalizados' : 'aviso informativo';
    const confirmation = window.confirm(
      `Se enviará un correo individual con ${typeLabel} a los acudientes elegibles que aún no hayan recibido esta misma comunicación para su inscripción. Los envíos confirmados o de resultado incierto se omitirán para evitar duplicados. ¿Desea continuar?`,
    );
    if (!confirmation) return;

    setStartingCampaign(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch('/api/admin/communications/campaigns', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ type }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No fue posible iniciar la campaña.');
      setCampaign(data.campaign);
      setMessage('La campaña quedó preparada y todavía no se ha enviado ningún correo. Haga clic en “Enviar siguiente lote” cuando autorice el envío.');
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : 'Error al iniciar el envío masivo.');
    } finally {
      setStartingCampaign(false);
    }
  };

  const handleAddSuppressions = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const emails = [...new Set(
      Array.from(
        suppressionInput.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi),
        (match) => match[0].toLowerCase(),
      ),
    )];
    if (!emails.length) {
      setError('Pegue al menos un correo de la notificación de entrega fallida.');
      return;
    }

    setSavingSuppressions(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch('/api/admin/communications/suppressions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ emails }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No fue posible bloquear los correos.');
      setSuppressionInput('');
      await fetchSummary();
      setMessage(data.message);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Error al actualizar la lista de supresión.');
    } finally {
      setSavingSuppressions(false);
    }
  };

  const handleRemoveSuppression = async (email: string) => {
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(`/api/admin/communications/suppressions/${encodeURIComponent(email)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No fue posible desbloquear el correo.');
      await fetchSummary();
      setMessage(data.message);
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : 'Error al quitar el bloqueo.');
    }
  };

  const downloadFailureReport = (failedCampaign: Campaign) => {
    const escapeCsvCell = (value: string) => {
      const safeValue = /^[\s]*[=+\-@]/.test(value) ? `'${value}` : value;
      return `"${safeValue.replace(/"/g, '""').replace(/[\r\n]/g, ' ')}"`;
    };
    const rows = [
      ['Correo', 'Motivo', 'Fecha del fallo'],
      ...failedCampaign.failures.map((failure) => [failure.email, failure.reason, failure.failedAt]),
    ];
    const csv = `\uFEFF${rows.map((row) => row.map(escapeCsvCell).join(';')).join('\r\n')}`;
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `reporte-fallos-${failedCampaign.type}-${failedCampaign.id}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const sending = startingCampaign || processingCampaign;
  const progress = campaign?.total ? Math.round((campaign.nextIndex / campaign.total) * 100) : 0;

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
          <div>
            <span className="text-xs font-bold uppercase tracking-wider text-blue-700">
              Comunicaciones oficiales
            </span>
            <h2 className="mt-1 text-xl font-black tracking-tight text-slate-900">
              Envío de correos a acudientes
            </h2>
            <p className="mt-2 max-w-3xl text-sm text-slate-600">
              Los correos masivos solo se envían cuando un funcionario lo autoriza desde este panel. Cada clic envía un lote de hasta cinco destinatarios; preparar una campaña no envía correos.
            </p>
          </div>
          <button
            type="button"
            onClick={fetchSummary}
            disabled={loading || sending}
            className="inline-flex items-center justify-center gap-2 self-start rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-blue-100 bg-blue-50 p-4">
            <p className="text-xs font-bold uppercase tracking-wide text-blue-800">Destinatarios elegibles</p>
            <p className="mt-1 text-2xl font-black text-blue-950">
              {loading ? '...' : summary?.eligibleRecipients ?? 0}
            </p>
            <p className="mt-1 text-xs text-blue-800">
              Inscripciones de continuidad con correo válido del acudiente
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-600">Servicio de correo</p>
            <p className="mt-1 text-lg font-black text-slate-900">
              {loading ? 'Consultando...' : summary?.mailProvider === 'gmail' ? 'Gmail' : summary?.mailProvider === 'smtp' ? 'SMTP' : 'No configurado'}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Las campañas se procesan en lotes para informar el avance y reducir errores.
            </p>
          </div>
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
            <p className="text-xs font-bold uppercase tracking-wide text-amber-800">Direcciones bloqueadas</p>
            <p className="mt-1 text-2xl font-black text-amber-950">
              {loading ? '...' : summary?.suppressions.length ?? 0}
            </p>
            <p className="mt-1 text-xs text-amber-800">
              {summary?.suppressedRecipients ?? 0} inscripciones elegibles afectadas; no recibirán comunicaciones
            </p>
          </div>
        </div>
      </section>

      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-800">
          <CheckCircle2 className="mt-0.5 h-4 w-4 flex-shrink-0" />
          {message}
        </p>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-50 text-violet-700">
            <Mail className="h-5 w-5" />
          </div>
          <div>
            <h3 className="font-bold text-slate-900">Correo de prueba</h3>
            <p className="text-xs text-slate-600">Envíe a una sola dirección antes de iniciar una campaña.</p>
          </div>
        </div>
        <form onSubmit={handleSendTest} className="mt-5 grid gap-3 md:grid-cols-[1fr_220px_auto]">
          <input
            type="email"
            required
            value={testEmail}
            onChange={(event) => setTestEmail(event.target.value)}
            placeholder="correo de prueba"
            className="min-w-0 rounded-xl border border-slate-300 px-4 py-2.5 text-sm outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
          />
          <select
            value={testType}
            onChange={(event) => setTestType(event.target.value as CampaignType)}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none focus:border-blue-600"
          >
            <option value="notice">Probar aviso informativo</option>
            <option value="receipt">Probar correo con PDF ficticio</option>
          </select>
          <button
            type="submit"
            disabled={sendingTest || sending || !summary?.mailProvider}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-violet-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-violet-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {sendingTest ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {sendingTest ? 'Enviando...' : 'Enviar prueba'}
          </button>
        </form>
        <p className="mt-2 text-xs text-slate-500">
          La prueba de comprobante adjunta un PDF ficticio; no contiene datos de un estudiante real.
        </p>
      </section>

      <section className="rounded-2xl border border-amber-200 bg-amber-50/50 p-6 shadow-sm">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-800">
            <Ban className="h-5 w-5" />
          </div>
          <div>
            <h3 className="font-bold text-slate-900">Bloquear correos con error de entrega</h3>
            <p className="mt-1 text-sm leading-relaxed text-slate-700">
              Copie aquí las direcciones que aparecen en los avisos “Mail Delivery Subsystem”. Las direcciones bloqueadas se omiten en todas las campañas y no recibirán códigos de edición. Gmail no comunica esos avisos diferidos a esta aplicación, por eso deben agregarse desde esta lista.
            </p>
          </div>
        </div>
        <form onSubmit={handleAddSuppressions} className="mt-4 space-y-3">
          <textarea
            value={suppressionInput}
            onChange={(event) => setSuppressionInput(event.target.value)}
            rows={3}
            placeholder="correo1@gmail.com&#10;correo2@gmail.com"
            className="w-full rounded-xl border border-amber-300 bg-white px-4 py-3 text-sm outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-100"
          />
          <button
            type="submit"
            disabled={savingSuppressions || !suppressionInput.trim()}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {savingSuppressions ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
            Bloquear direcciones
          </button>
        </form>

        {!!summary?.suppressions.length && (
          <div className="mt-5 overflow-hidden rounded-xl border border-amber-200 bg-white">
            <div className="border-b border-amber-100 px-4 py-3 text-sm font-bold text-slate-800">
              Lista de supresión ({summary.suppressions.length})
            </div>
            <ul className="divide-y divide-slate-100">
              {summary.suppressions.map((suppression) => (
                <li key={suppression.email} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="break-all text-sm font-semibold text-slate-800">{suppression.email}</p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {suppression.source === 'automatic' ? 'Rechazo permanente del servidor' : 'Agregado por funcionario'}
                      {suppression.reason ? ` · ${suppression.reason}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveSuppression(suppression.email)}
                    aria-label={`Quitar bloqueo de ${suppression.email}`}
                    className="flex-shrink-0 rounded-lg p-2 text-slate-500 hover:bg-red-50 hover:text-red-700"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
            <FileText className="h-5 w-5" />
          </div>
          <div>
            <h3 className="font-bold text-slate-900">Envíos masivos</h3>
            <p className="text-xs text-slate-600">
              Se incluirán únicamente inscripciones de continuidad con correo de acudiente válido.
            </p>
          </div>
        </div>

        <div className="mt-5 grid gap-4 lg:grid-cols-2">
          <article className="rounded-xl border border-slate-200 p-4">
            <h4 className="font-bold text-slate-900">Aviso de descarga y modificaciones</h4>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Informa el enlace de búsqueda, que se requiere el documento del estudiante para descargar y que las modificaciones se autorizan con un código enviado al correo registrado.
            </p>
            <button
              type="button"
              onClick={() => handleStartCampaign('notice')}
              disabled={loading || sending || !summary?.mailProvider || !summary.eligibleRecipients || campaign?.status === 'RUNNING'}
              className="mt-4 inline-flex items-center justify-center gap-2 rounded-xl bg-blue-800 px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-900 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {startingCampaign && campaign?.type === 'notice' ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Enviar aviso masivo
            </button>
          </article>

          <article className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
            <h4 className="font-bold text-slate-900">Comprobantes individuales en PDF</h4>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Envía a cada acudiente el PDF correspondiente a su inscripción e incluye el recordatorio de llevarlo firmado. Si ya lo descargó y entregó, se le pide hacer caso omiso.
            </p>
            <button
              type="button"
              onClick={() => handleStartCampaign('receipt')}
              disabled={loading || sending || !summary?.mailProvider || !summary.eligibleRecipients || campaign?.status === 'RUNNING'}
              className="mt-4 inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {startingCampaign && campaign?.type === 'receipt' ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Enviar comprobantes PDF
            </button>
          </article>
        </div>

        {campaign && (
          <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div>
                <p className="font-bold text-slate-900">
                  {campaign.type === 'receipt' ? 'Campaña de comprobantes PDF' : 'Campaña de aviso'}
                  {' · '}
                  {campaign.status === 'COMPLETED' ? 'Finalizada' : 'En curso'}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Procesados {campaign.nextIndex} de {campaign.total} · Enviados {campaign.sentCount} · Fallidos {campaign.failedCount}
                  {campaign.skippedCount > 0 && ` · Omitidos para evitar reenvíos ${campaign.skippedCount}`}
                  {campaign.suppressedCount > 0 && ` · Bloqueados por error de entrega ${campaign.suppressedCount}`}
                </p>
                {campaign.retryAfter && (
                  <p className="mt-1 text-xs font-semibold text-amber-800">
                    Gmail pausó temporalmente el envío. Puede reanudarlo después de las{' '}
                    {new Date(campaign.retryAfter).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}.
                  </p>
                )}
              </div>
              {campaign.status === 'RUNNING' && (
                <button
                  type="button"
                  onClick={() => processCampaign(campaign.id)}
                  disabled={sending}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-blue-300 bg-white px-4 py-2 text-xs font-bold text-blue-800 hover:bg-blue-50 disabled:opacity-60"
                >
                  {processingCampaign ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                  {processingCampaign ? 'Enviando lote...' : 'Enviar siguiente lote'}
                </button>
              )}
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-200">
              <div className="h-full rounded-full bg-blue-700 transition-all" style={{ width: `${progress}%` }} />
            </div>
          </div>
        )}

        {campaign?.status === 'COMPLETED' && campaign.failedCount > 0 && (
          <section className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div>
                <h4 className="font-bold text-red-900">Reporte de correos fallidos</h4>
                <p className="mt-1 text-xs text-red-800">
                  {campaign.failures.length} destinatarios con su motivo de fallo. Las campañas anteriores a esta mejora podrían no tener el motivo registrado.
                </p>
              </div>
              <button
                type="button"
                onClick={() => downloadFailureReport(campaign)}
                disabled={!campaign.failures.length}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-bold text-red-800 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Download className="h-4 w-4" />
                Descargar reporte CSV
              </button>
            </div>
            {campaign.failures.length > 0 && (
              <div className="mt-4 max-h-80 overflow-auto rounded-lg border border-red-200 bg-white">
                <table className="w-full min-w-[560px] text-left text-xs">
                  <thead className="sticky top-0 bg-red-100 text-red-900">
                    <tr>
                      <th className="px-3 py-2 font-bold">Correo</th>
                      <th className="px-3 py-2 font-bold">Motivo</th>
                      <th className="px-3 py-2 font-bold">Fecha</th>
                    </tr>
                  </thead>
                  <tbody>
                    {campaign.failures.map((failure, index) => (
                      <tr key={`${campaign.id}-${index}`} className="border-t border-slate-100 align-top">
                        <td className="px-3 py-2 text-slate-800">{failure.email}</td>
                        <td className="px-3 py-2 text-slate-700">{failure.reason}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-slate-600">
                          {failure.failedAt ? new Date(failure.failedAt).toLocaleString('es-CO') : 'No registrada'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {campaign?.status === 'COMPLETED' && campaign.failedCount === 0 && (
          <p className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-800">
            Todos los correos de esta campaña se enviaron sin errores.
          </p>
        )}

        {!loading && summary?.eligibleRecipients === 0 && (
          <p className="mt-4 text-sm text-amber-800">
            No hay inscripciones elegibles para enviar correos.
          </p>
        )}
      </section>

      <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs leading-relaxed text-amber-900">
        <ShieldCheck className="mt-0.5 h-4 w-4 flex-shrink-0" />
        El envío es individual y requiere confirmación. Verifique primero el correo de prueba; los PDF contienen información personal y se adjuntan solo al destinatario de cada registro.
      </div>
    </div>
  );
};
