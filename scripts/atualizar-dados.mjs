import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atualizarGtfs } from './download-gtfs.mjs';

const raiz = fileURLToPath(new URL('../', import.meta.url));
const trava = path.join(raiz, '.atualizacao-em-curso');
const lerJson = async arquivo => JSON.parse(await readFile(arquivo, 'utf8'));
const fontes = [
  ['botoeiras-eptc', 'botoeiras', 'local', 'geocode-botoeiras.mjs'],
  ['obras-smoi', 'obras', 'nome', 'geocode-obras.mjs'],
];

function validar(linhas, id, nome, anterior) {
  if (!Array.isArray(linhas) || !linhas.length || Math.abs(linhas.length - anterior) > anterior * 0.25)
    throw new Error('Quantidade fora da faixa esperada.');
  const ids = new Set();
  for (const linha of linhas) {
    if (!linha[id] || ids.has(linha[id]) || !linha[nome]?.trim() ||
        !Number.isFinite(linha.lat) || !Number.isFinite(linha.lon) ||
        linha.lat < -31 || linha.lat > -29 || linha.lon < -52 || linha.lon > -50)
      throw new Error('Registro duplicado, incompleto ou fora da área.');
    ids.add(linha[id]);
  }
}

async function preparar(pasta) {
  const publicacao = [];
  const dados = path.join(raiz, 'public/data');
  const estadoArquivo = path.join(raiz, 'scripts/fontes-locais.json');
  const estado = await lerJson(estadoArquivo);
  const tatil = (await lerJson(path.join(dados, 'paradas-tatil-eptc.json'))).paradas;
  validar(tatil, 'stop_id', 'stop_name', estado.total_tatil);
  estado.total_tatil = tatil.length;
  const dadosTemp = path.join(pasta, 'public/data');
  const scriptsTemp = path.join(pasta, 'scripts');
  await mkdir(dadosTemp, { recursive: true });
  await mkdir(scriptsTemp);
  for (const [base, chave, nome, script] of fontes) {
    const bruto = base + '-bruto.json';
    const entrada = await readFile(path.join(dados, bruto));
    const hash = createHash('sha256').update(entrada.toString('utf8').replace(/\r\n/g, '\n')).digest('hex');
    const anterior = (await lerJson(path.join(dados, base + '.json')))[chave];
    validar(anterior, 'id', nome, estado[base].total);
    if (hash === estado[base].sha256) continue;
    await writeFile(path.join(dadosTemp, bruto), entrada);
    const gerador = path.join(scriptsTemp, script);
    await copyFile(path.join(raiz, 'scripts', script), gerador);
    execFileSync(process.execPath, [gerador], { stdio: 'inherit', timeout: 3600000 });
    const registros = (await lerJson(path.join(dadosTemp, base + '.json')))[chave];
    validar(registros, 'id', nome, anterior.length);
    for (const arquivo of [base + '.json', base + '-pendentes.json'])
      publicacao.push([path.join(dadosTemp, arquivo), path.join(dados, arquivo)]);
    estado[base] = { sha256: hash, total: registros.length };
  }
  const stops = path.join(raiz, 'public/gtfs/stops.txt');
  const candidato = path.join(pasta, 'stops.txt');
  await copyFile(stops, candidato);
  const resultado = await atualizarGtfs(candidato);
  publicacao.push([candidato, stops]);
  estado.gtfs = resultado;
  const manifesto = path.join(pasta, 'fontes-locais.json');
  await writeFile(manifesto, JSON.stringify(estado, null, 2) + '\n');
  publicacao.push([manifesto, estadoArquivo]);
  return publicacao;
}

await mkdir(trava);
try {
  const pasta = await mkdtemp(path.join(trava, 'lote-'));
  const arquivos = await preparar(pasta);
  const publicados = [];
  try {
    for (const [candidato, destino] of arquivos) {
      const backup = path.join(pasta, 'anterior-' + publicados.length);
      await copyFile(destino, backup);
      await rename(candidato, destino);
      publicados.push([backup, destino]);
    }
  } catch (erro) {
    for (const [backup, destino] of publicados.reverse()) await rename(backup, destino);
    throw erro;
  }
  console.log('Atualização validada e concluída.');
} finally {
  await rm(trava, { recursive: true, force: true });
}
