// Modo demonstração: gera dados de crédito FICTÍCIOS, no mesmo formato da Dabra,
// para ver o visual sem chave. O mesmo CNPJ sempre gera o mesmo cenário.

function gerador(cnpj) {
  let a = [...String(cnpj)].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 2654435761) >>> 0, 7);
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const CREDORES = [
  ['BANCO EXEMPLO S.A.', '00.000.000/0001-91', 'FINANCIAMENTOS'],
  ['FINANCEIRA MODELO S.A.', '11.111.111/0001-11', 'EMPRESTIMO'],
  ['DISTRIBUIDORA FICTICIA LTDA', '22.222.222/0001-22', 'DUPLICATA'],
  ['TELECOM DEMONSTRACAO S.A.', '33.333.333/0001-33', 'TELEFONIA'],
  ['FORNECEDOR TESTE LTDA', '44.444.444/0001-44', 'OPERACOES COMERCIAIS'],
];

function gerarDemo(slug, cnpj, uf = 'SP') {
  const r = gerador(cnpj);
  const cenario = r() < 0.34 ? 'bom' : r() < 0.6 ? 'medio' : 'ruim';
  const int = (min, max) => Math.floor(min + r() * (max - min + 1));
  const dataBR = (diasAtras) => { const d = new Date(Date.now() - diasAtras * 864e5); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} 00:00:00`; };
  const dataISO = (diasAtras) => new Date(Date.now() - diasAtras * 864e5).toISOString().slice(0, 10);
  const doc = String(cnpj).replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');

  if (slug === 'detalhamento-negativo') {
    const qtd = cenario === 'bom' ? 0 : cenario === 'medio' ? int(0, 1) : int(1, 3);
    const negativacoes = Array.from({ length: qtd }, (_, i) => {
      const [credor, documentoCredor, motivo] = CREDORES[int(0, CREDORES.length - 1)];
      const dias = int(30, 700);
      return { valor: int(800, 48000) + int(0, 99) / 100, credor, documentoCredor, motivo, numeroContrato: String(int(100000000, 999999999)).padStart(12, '0'),
        tipoParticipacao: 'PRINCIPAL', situacao: 'ATIVO', dataOcorrencia: dataBR(dias), dataInclusao: dataBR(dias - 10) };
    });
    const protestos = cenario === 'ruim' && r() < 0.6 ? [{ cartorio: `${int(1, 10)}º Tabelião de Protesto`, cidade: 'São Paulo', valor: int(500, 15000) + 0.5, dataProtesto: dataBR(int(20, 400)).slice(0, 10) }] : [];
    const total = [...negativacoes, ...protestos].reduce((s, x) => s + x.valor, 0);
    return { observacao: null, pessoaFisica: null, documentoConsultado: doc, pessoaJuridica: { pendenciaFinanceira: {
      status: negativacoes.length || protestos.length ? 'Consta Pendência' : 'Não Consta Pendência', totalPendencia: Math.round(total * 100) / 100,
      negativacoes, protestos, acoesJudiciais: [], recuperacoesJudiciaisFalencias: [], chequesSemFundo: [] } } };
  }

  if (slug === 'score-credito-quod') {
    const score = cenario === 'bom' ? int(720, 960) : cenario === 'medio' ? int(601, 719) : int(180, 600);
    const faixa = score <= 600 ? 'Alto índice de inadimplência' : score <= 700 ? 'Médio índice de inadimplência' : 'Baixo índice de inadimplência';
    const motivos = score > 700 ? ['Histórico de pagamentos pontual', 'Tempo de atividade consolidado'] : score > 600 ? ['Atrasos pontuais nos últimos 12 meses', 'Consultas recentes ao CNPJ'] : ['Pendências financeiras ativas', 'Alto volume de consultas recentes', 'Atrasos recorrentes'];
    return { observacao: null, pessoaFisica: null, documentoConsultado: doc, pessoaJuridica: { score, faixaScore: faixa, motivos,
      indicadoresNegocio: [
        { indicador: 'Pontualidade de pagamento', status: score > 700 ? 'Regular' : 'Irregular', risco: score > 700 ? 'Baixo' : score > 600 ? 'Médio' : 'Alto', observacao: '—' },
        { indicador: 'Consultas nos últimos 90 dias', status: String(int(1, 25)), risco: score > 600 ? 'Baixo' : 'Médio', observacao: '—' },
      ] } };
  }

  if (slug === 'processos-agrupada') {
    const total = cenario === 'bom' ? int(0, 2) : cenario === 'medio' ? int(1, 8) : int(4, 25);
    const reu = Math.min(total, cenario === 'bom' ? 0 : int(1, Math.max(1, Math.ceil(total * 0.7))));
    const autor = total - reu;
    const areas = [['Trabalhista', 'Trabalho'], ['Cível', 'Cível'], ['Tributário', 'Público'], ['Consumidor', 'Cível']];
    let resto = total;
    const areasDireito = total ? areas.slice(0, int(1, 3)).map(([areaDireito, tipoAreaDireito], i, l) => {
      const n = i === l.length - 1 ? resto : int(0, resto); resto -= n;
      return { areaDireito, tipoAreaDireito, totalProcessosArea: n, totalValorProcessosArea: String(n * int(3000, 40000)) };
    }).filter((a) => a.totalProcessosArea > 0) : [];
    const anoAtual = new Date().getFullYear();
    const porAno = {}; for (let i = 0; i < total; i++) { const a = anoAtual - int(0, 5); porAno[a] = (porAno[a] || 0) + 1; }
    return { documentoConsultado: doc, totalProcessos: total,
      resumoProcessos: { comoReu: reu, comoAutor: autor, poloIndeterminado: 0, valorTotalComoReu: reu * int(5000, 60000) },
      areasDireito,
      tribunais: total ? [{ tribunal: `TJ${uf}`, totalPorTribunal: Math.ceil(total / 2) }, { tribunal: 'TRT2', totalPorTribunal: Math.floor(total / 2) }].filter((t) => t.totalPorTribunal) : [],
      segmentos: areasDireito.map((a) => ({ segmento: a.areaDireito, totalPorSegmento: a.totalProcessosArea })),
      distribuicaoPorAno: Object.entries(porAno).map(([ano, totalPorAno]) => ({ ano: Number(ano), totalPorAno })), observacoes: null };
  }

  if (slug === 'pgfn-devedores') {
    const deve = cenario === 'ruim' && r() < 0.6;
    const naturezas = deve ? Array.from({ length: int(1, 3) }, () => {
      const trib = r() < 0.5;
      return { numeroInscricao: `80 ${int(2, 7)} ${int(10, 26)} ${int(100000, 999999)}-${int(10, 99)}`, tipoDivida: trib ? 'Tributária' : 'Previdenciária',
        total: int(3000, 180000) + 0.37, dataInscricao: dataISO(int(60, 1500)), situacaoInscricao: 'Ativa em cobrança', receitaPrincipal: trib ? ['IRPJ', 'COFINS', 'CSLL'][int(0, 2)] : 'Contribuição previdenciária' };
    }) : [];
    const total = naturezas.reduce((s, n) => s + n.total, 0);
    return { documentoConsultado: doc, possuiDivida: deve, status: deve ? 'Consta dívida ativa' : 'Nada consta', totalDivida: Math.round(total * 100) / 100,
      totalTributario: naturezas.filter((n) => n.tipoDivida === 'Tributária').reduce((s, n) => s + n.total, 0),
      totalPrevidenciario: naturezas.filter((n) => n.tipoDivida !== 'Tributária').reduce((s, n) => s + n.total, 0), naturezas };
  }
  return {};
}

module.exports = { gerarDemo };
