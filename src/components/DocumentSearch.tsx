import React, { FormEvent, useState } from 'react';
import { AlertCircle, Download, FileText, LoaderCircle, Search } from 'lucide-react';
import { Inscription } from '../types';
import { generateInscriptionPDF } from '../utils/pdfGenerator';

export const DocumentSearch: React.FC = () => {
  const [documentNumber, setDocumentNumber] = useState('');
  const [inscription, setInscription] = useState<Inscription | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  const handleSearch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalizedDocument = documentNumber.trim();
    if (!normalizedDocument) {
      setError('Ingrese el número de documento del estudiante.');
      setInscription(null);
      return;
    }

    setSearching(true);
    setError(null);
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

  return (
    <section className="bg-white rounded-3xl p-6 sm:p-8 shadow-xl border border-slate-200">
      <div className="max-w-xl mx-auto">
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
            <button
              type="button"
              onClick={() => generateInscriptionPDF(inscription)}
              className="inline-flex flex-shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-800"
            >
              <Download className="w-4 h-4" />
              Descargar PDF
            </button>
          </div>
        )}
      </div>
    </section>
  );
};
