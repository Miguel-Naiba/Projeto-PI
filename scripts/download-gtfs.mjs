import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { parse } from 'csv-parse/sync';
import AdmZip from 'adm-zip';

const origem = 'https://dadosabertos.poa.br/dataset/1fe9c2c1-9fbe-48ea-841b-61e30597ecd6/resource/b3bce61f-78ee-49eb-be57-6236d82bd5e0/download/arquivo-gtfs.zip';
const limiteBytes = 128 * 1024 * 1024;
const destinoPadrao = fileURLToPath(new URL('../public/gtfs/stops.txt', import.meta.url));

function contarParadas(csv) {
  const linhas = parse(csv, { columns: true, bom: true, skip_empty_lines: true });
  const ids = new Set();
  for (const linha of linhas) {
    const { stop_id, stop_name, stop_lat, stop_lon } = linha;
    if (!stop_id?.trim() || !stop_name?.trim() || ids.has(stop_id) ||
        !stop_lat?.trim() || !stop_lon?.trim() ||
        !(Number(stop_lat) >= -31 && Number(stop_lat) <= -29) ||
        !(Number(stop_lon) >= -52 && Number(stop_lon) <= -50)) {
      throw new Error('Parada inválida ou duplicada.');
    }
    ids.add(stop_id);
  }
  if (!ids.size) throw new Error('GTFS vazio.');
  return ids.size;
}

export async function atualizarGtfs(destino = destinoPadrao, consultar = fetch) {
  const resposta = await consultar(origem, { signal: AbortSignal.timeout(90000) });
  if (!resposta.ok || !resposta.body) throw new Error(`Consulta GTFS falhou: HTTP ${resposta.status}`);
  const partes = [];
  let tamanho = 0;
  for await (const parte of resposta.body) {
    tamanho += parte.length;
    if (tamanho > limiteBytes) throw new Error('Arquivo GTFS excede o limite.');
    partes.push(parte);
  }
  const zip = new AdmZip(Buffer.concat(partes));
  const entrada = zip.getEntry('stops.txt');
  if (!entrada || entrada.header.size > 16 * 1024 * 1024) throw new Error('stops.txt inválido.');
  const dados = entrada.getData();
  const total = contarParadas(dados);
  const anterior = contarParadas(await readFile(destino));
  if (Math.abs(total - anterior) > anterior * 0.25) throw new Error('Variação de paradas acima de 25%.');
  const temporario = destino + '.' + randomUUID();
  try {
    await writeFile(temporario, dados, { flag: 'wx' });
    await rename(temporario, destino);
  } finally {
    await rm(temporario, { force: true });
  }
  return { origem, consultado_em: new Date().toISOString(), ultima_modificacao_http: resposta.headers.get('last-modified'), total };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  console.log(JSON.stringify(await atualizarGtfs()));
}
