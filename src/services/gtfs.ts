import { parse } from 'csv-parse/browser/esm/sync';
import type { ParadaOnibus } from '../types';

function linhaParaParada(linha: Record<string, string>): ParadaOnibus {
  return {
    idParada: linha['stop_id'] ?? '',
    nomeParada: linha['stop_name'] ?? 'Parada sem nome',
    latParada: parseFloat(linha['stop_lat'] ?? '0'),
    lonParada: parseFloat(linha['stop_lon'] ?? '0'),
  };
}

function paradaValida(p: ParadaOnibus): boolean {
  return !!p.idParada && !isNaN(p.latParada) && p.latParada !== 0 && !isNaN(p.lonParada) && p.lonParada !== 0;
}

let paradasEmCache: ParadaOnibus[] | null = null;

export async function carregarParadasGtfs(): Promise<ParadaOnibus[]> {
  if (paradasEmCache) return paradasEmCache;

  const res = await fetch('/gtfs/stops.txt');
  if (!res.ok) throw new Error(`HTTP ${res.status} ao buscar stops.txt`);

  const texto = await res.text();
  paradasEmCache = (parse(texto, { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[]).map(linhaParaParada).filter(paradaValida);
  return paradasEmCache;
}
