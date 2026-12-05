const { test } = require('node:test');
const assert = require('node:assert/strict');
const { analisarRede } = require('../src/models/analiseRede');

test('coleta detalhada preserva histórico básico e indicadores gerais', {
    skip: process.env.AEROGUARD_TEST_DB !== 'true'
}, async t => {
    const mysql = require('mysql2');
    const criarPool = mysql.createPool;
    let pool;
    t.mock.method(mysql, 'createPool', config => (pool = criarPool(config)));
    const database = require('../src/database/config');
    const model = require('../src/models/redeModel');
    const [empresa] = await database.executar("SELECT id FROM empresa WHERE codigoIATA = 'GRU'");
    const [componente] = await database.executar("SELECT id FROM componentes WHERE nome = 'Rede'");
    const maquina = await database.executar(
        "INSERT INTO maquina (hostname, so, macAddress, fkEmpresa) VALUES ('TESTE-INTERVALOS', 'Linux', '02:00:00:ee:dd:cc', ?)", [empresa.id]);
    const maquinaId = maquina.insertId;
    t.after(async () => {
        try {
            await database.executar('DELETE FROM captura WHERE maquina_id = ?', [maquinaId]);
            await database.executar('DELETE FROM configuracao_maquina WHERE maquina_captura_id = ?', [maquinaId]);
            await database.executar('DELETE FROM maquina WHERE id = ?', [maquinaId]);
        } finally {
            await pool.promise().end();
        }
    });
    const configuracao = await database.executar(
        'INSERT INTO configuracao_maquina (disponibilidade, maquina_captura_id, componentes_id) VALUES (1, ?, ?)', [maquinaId, componente.id]);
    const cfg = configuracao.insertId;
    const inicio = Math.floor(Date.now() / 60000) * 60000 - 60000 + 123;
    const horario = instante => new Date(instante).toISOString().slice(0, 23).replace('T', ' ');
    const linha = (tipo, valor, unidade, instante, descricao = null) =>
        [tipo + 'eth0', valor, horario(instante), unidade, maquinaId, componente.id, cfg, cfg, descricao];
    const rows = [
        linha('Coletado - ', inicio, 'epoch_ms', inicio, 'PRIMEIRA_LEITURA'),
        linha('Estado - ', 1, 'estado', inicio, 'UP')
    ];
    for (const [i, rx, tx, erroRx, erroTx, drops] of [[1, 12500, 2500, 3, 0, 1], [2, 25000, 5000, 0, 1, 2]]) {
        const fim = inicio + i * 5000;
        rows.push(linha('Coletado - ', fim, 'epoch_ms', fim), linha('Inicio - ', fim - 5000, 'epoch_ms', fim),
            linha('Duracao - ', 5e9, 'ns', fim), linha('RX bytes - ', rx, 'bytes', fim),
            linha('TX bytes - ', tx, 'bytes', fim), linha('RX erros - ', erroRx, 'eventos', fim),
            linha('TX erros - ', erroTx, 'eventos', fim), linha('RX drops - ', drops, 'eventos', fim),
            linha('Estado - ', 1, 'estado', fim, 'UP'));
    }
    const inserir = values => database.executar(`INSERT INTO captura
        (tipo, valor, data_hora, unidade_medida, maquina_id, componentes_id,
        configuracao_maquina_maquina_id, configuracao_maquina_componentes_id, descricao) VALUES ?`, [values]);
    await inserir([5000, 10000].flatMap(deslocamentoMs => [
        linha('Download - ', 0.02, 'Mbps', inicio + deslocamentoMs),
        linha('Upload - ', 0.004, 'Mbps', inicio + deslocamentoMs)
    ]));
    const monitoramento = require('../src/models/monitoramentoModel');
    const { consultarRede } = require('../src/controllers/redeController');
    const selecao = { maquinaId: String(maquinaId), interface: 'eth0', periodo: '1h' };
    const basica = await consultarRede(empresa.id, selecao);
    assert.equal(basica.fonte, 'BASICA');
    assert.equal(basica.indicadores.picoRx, 0.02);
    assert.equal(basica.indicadores.volumeRxBytes, null);
    assert.equal(basica.indicadores.errosRx, null);
    const ultimasAntes = await monitoramento.ultimasMetricas(empresa.id, maquinaId);
    const maximosAntes = await monitoramento.maximosHistoricos(empresa.id);
    assert.equal(ultimasAntes.length, 1);
    assert.equal(ultimasAntes[0].unidade, 'Mbps');
    await inserir(rows);
    await inserir([linha('RX pps - ', 50000, 'pps', inicio + 10000),
        ['TCP SYN-RECV', 10000, horario(inicio + 10000), 'conexoes', maquinaId, componente.id, cfg, cfg, null]]);
    assert.deepEqual(await monitoramento.ultimasMetricas(empresa.id, maquinaId), ultimasAntes);
    assert.deepEqual(await monitoramento.maximosHistoricos(empresa.id), maximosAntes);
    assert.equal((await consultarRede(empresa.id, selecao)).fonte, 'AMPLIADA');
    assert.equal((await consultarRede(empresa.id, { ...selecao, fonte: 'basica' })).fonte, 'BASICA');
    assert.equal(await model.possuiDetalhesRede(empresa.id), true);
    const interfaces = await model.interfacesRede(empresa.id, true);
    const atual = interfaces.find(i => i.maquinaId === maquinaId && i.interface === 'eth0');
    assert.equal(new Date(atual.coletadoEm).getTime(), inicio + 10000);
    assert.equal(atual.estado, 'UP');
    const de = new Date(inicio - 1000), ate = new Date(inicio + 15000);
    const consultar = () => model.serieRede(empresa.id, maquinaId, 'eth0', de, ate, true);
    const serie = await consultar();
    assert.equal(serie.length, 3);
    assert.equal(new Date(serie[1].inicio_em).getTime(), inicio);
    const k = analisarRede(serie, 'AMPLIADA', de, ate).indicadores;
    assert.equal(k.volumeRxBytes, 37500);
    assert.equal(k.volumeTxBytes, 7500);
    assert.equal(k.duracaoObservadaSegundos, 10);
    assert.equal(k.mediaRx, 0.03);
    assert.equal(k.errosRx, 3);
    assert.equal(k.errosTx, 1);
    assert.equal(k.descartesRx, 3);
    assert.equal(k.intervalosValidos, 2);
    assert.deepEqual(await model.serieRede(empresa.id + 1, maquinaId, 'eth0', de, ate, true), []);
    await inserir([linha('Coletado - ', inicio + 5000, 'epoch_ms', inicio + 5000)]);
    const repetidas = await consultar();
    assert.equal(repetidas.filter(l => l.motivo_intervalo === 'LEITURAS_DUPLICADAS').length, 1);
    const semDuplicacao = analisarRede(repetidas, 'AMPLIADA', de, ate).indicadores;
    assert.equal(semDuplicacao.volumeRxBytes, 25000);
    assert.equal(semDuplicacao.intervalosValidos, 1);
});
