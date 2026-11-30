import React, { FormEvent, useState } from 'react';
import { AlertCircle, Download, FileText, KeyRound, LoaderCircle, Pencil, Search, ShieldCheck } from 'lucide-react';
import { BusStop, EducationalInstitution, Inscription } from '../types';
import { generateInscriptionPDF } from '../utils/pdfGenerator';
import { StudentForm } from './StudentForm';

interface DocumentSearchProps {
  busStops: BusStop[];
  institutions: EducationalInstitution[];
  grades: string[];
  authorizationText: string;
}

export const DocumentSearch: React.FC<DocumentSearchProps> = ({
  busStops,
  institutions,
  grades,
  authorizationText,
}) => {
  const [documentNumber, setDocumentNumber] = useState('');
  const [inscription, setInscription] = useState<Inscription | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [requestingCode, setRequestingCode] = useState(false);
  const [verifyingCode, setVerifyingCode] = useState(false);
  const [verificationRequested, setVerificationRequested] = useState(false);
  const [verificationCode, setVerificationCode] = useState('');
  const [editToken, setEditToken] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const clearEditState = () => {
    setVerificationRequested(false);
    setVerificationCode('');
    setEditToken(null);
    setIsEditing(false);
    setNotice(null);
  };

  const handleSearch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalizedDocument = documentNumber.trim();
    if (!normalizedDocument) {
      setError('Ingrese el número de documento del estudiante.');
      setInscription(null);
      clearEditState();
      return;
    }

    setSearching(true);
    setError(null);
    clearEditState();
    setInscription(null);
    try {
      const response = await fetch('/api/public/inscriptions/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ documentNumber: normalizedDocument }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'No fue posible consultar el comprobante.');
      }
      setInscription(data.inscription);
    } catch (searchError) {
      setError(searchError instanceof Error ? searchError.message : 'Ocurrió un error al consultar.');
    } finally {
      setSearching(false);
    }
  };

  const handleRequestCode = async () => {
    if (!inscription) return;
    setRequestingCode(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/public/inscriptions/edit/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ documentNumber: inscription.student?.documentNumber }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'No fue posible solicitar el código.');
      }
      setVerificationRequested(true);
      setVerificationCode('');
      setNotice(data.message);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Ocurrió un error al solicitar el código.');
    } finally {
      setRequestingCode(false);
    }
  };

  const handleVerifyCode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!inscription) return;
    setVerifyingCode(true);
    setError(null);
    try {
      const response = await fetch('/api/public/inscriptions/edit/verify-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentNumber: inscription.student?.documentNumber,
          code: verificationCode.trim(),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'No fue posible verificar el código.');
      }
      setEditToken(data.editToken);
      setIsEditing(true);
      setNotice('Correo verificado. Puede editar los datos de la inscripción.');
    } catch (verificationError) {
      setError(verificationError instanceof Error ? verificationError.message : 'Ocurrió un error al verificar.');
    } finally {
      setVerifyingCode(false);
    }
  };

  const handleEditSuccess = (updatedInscription: Inscription) => {
    setInscription(updatedInscription);
    clearEditState();
    setError(null);
    setNotice('La información de la inscripción fue actualizada correctamente.');
  };

  return (
    <section
      id="buscar-comprobante"
      className="scroll-mt-28 bg-white rounded-3xl p-6 sm:p-8 shadow-xl border border-slate-200"
    >
      <div className={isEditing ? 'w-full' : 'max-w-xl mx-auto'}>
        <div className="flex items-start gap-3 mb-5">
          <div className="w-11 h-11 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center flex-shrink-0">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-black text-slate-900">Consultar y descargar comprobante</h2>
            <p className="text-sm text-slate-600 mt-1">
              Ingrese únicamente el número de documento del estudiante registrado.
            </p>
          </div>
        </div>

        <form onSubmit={handleSearch} className="flex flex-col sm:flex-row gap-3">
          <label className="sr-only" htmlFor="student-document-search">Número de documento del estudiante</label>
          <input
            id="student-document-search"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            maxLength={50}
            value={documentNumber}
            onChange={(event) => setDocumentNumber(event.target.value)}
            placeholder="Número de documento"
            className="min-w-0 flex-1 rounded-xl border border-slate-300 px-4 py-3 text-sm text-slate-900 outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-100"
          />
          <button
            type="submit"
            disabled={searching}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-800 px-5 py-3 text-sm font-bold text-white transition-colors hover:bg-blue-900 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {searching ? <LoaderCircle className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
            {searching ? 'Buscando...' : 'Buscar'}
          </button>
        </form>

        <p className="mt-2 text-xs text-slate-500">
          El número se utiliza solo para esta consulta y no queda guardado.
        </p>

        {error && (
          <p role="alert" className="mt-4 flex items-center gap-2 text-sm font-semibold text-red-700">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            {error}
          </p>
        )}

        {inscription && (
          <div className="mt-5 flex flex-col gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-bold text-emerald-900">Comprobante encontrado</p>
              <p className="mt-1 text-sm text-emerald-800">Ya puede descargar el PDF de la inscripción.</p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={() => generateInscriptionPDF(inscription)}
                className="inline-flex flex-shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-800"
              >
                <Download className="w-4 h-4" />
                Descargar PDF
              </button>
              {!isEditing && !verificationRequested && (
                <button
                  type="button"
                  onClick={handleRequestCode}
                  disabled={requestingCode}
                  className="inline-flex flex-shrink-0 items-center justify-center gap-2 rounded-xl border border-blue-300 bg-white px-4 py-2.5 text-sm font-bold text-blue-800 hover:bg-blue-50 disabled:opacity-60"
                >
                  {requestingCode ? <LoaderCircle className="w-4 h-4 animate-spin" /> : <Pencil className="w-4 h-4" />}
                  {requestingCode ? 'Solicitando...' : 'Editar información'}
                </button>
              )}
            </div>
          </div>
        )}

        {notice && (
          <p role="status" className="mt-4 flex items-center gap-2 text-sm font-semibold text-blue-800">
            <ShieldCheck className="w-4 h-4 flex-shrink-0" />
            {notice}
          </p>
        )}

        {inscription && verificationRequested && !isEditing && (
          <form onSubmit={handleVerifyCode} className="mt-4 rounded-2xl border border-blue-200 bg-blue-50 p-4">
            <label htmlFor="edit-verification-code" className="mb-2 block text-sm font-bold text-blue-950">
              Código enviado al correo registrado del acudiente
            </label>
            <p className="mb-3 text-xs text-blue-800">
              Ingrese el código de seis dígitos. Es válido durante 10 minutos.
            </p>
            <div className="flex flex-col gap-3 sm:flex-row">
              <input
                id="edit-verification-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                value={verificationCode}
                onChange={(event) => setVerificationCode(event.target.value.replace(/\D/g, ''))}
                placeholder="000000"
                className="min-w-0 flex-1 rounded-xl border border-blue-200 bg-white px-4 py-2.5 text-sm tracking-[0.3em] outline-none focus:border-blue-700"
              />
              <button
                type="submit"
                disabled={verifyingCode || verificationCode.length !== 6}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-800 px-5 py-2.5 text-sm font-bold text-white hover:bg-blue-900 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {verifyingCode ? <LoaderCircle className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
                {verifyingCode ? 'Verificando...' : 'Verificar código'}
              </button>
              <button
                type="button"
                onClick={handleRequestCode}
                disabled={requestingCode || verifyingCode}
                className="rounded-xl border border-blue-300 bg-white px-4 py-2.5 text-sm font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-60"
              >
                {requestingCode ? 'Solicitando...' : 'Solicitar otro código'}
              </button>
            </div>
          </form>
        )}

        {inscription && isEditing && editToken && (
          <div className="mt-6">
            <StudentForm
              busStops={busStops}
              institutions={institutions}
              grades={grades}
              authorizationText={authorizationText}
              onCancel={() => clearEditState()}
              onSuccess={() => undefined}
              initialInscription={inscription}
              editToken={editToken}
              onEditSuccess={handleEditSuccess}
            />
          </div>
        )}
      </div>
    </section>
  );
};
