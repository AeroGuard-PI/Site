"use strict";

const { parseArgs } = require("node:util");
const fs = require("node:fs");
const mysql = require("mysql2/promise");

const { values } = parseArgs({ options: {
    empresa: { type: "string" }, maquina: { type: "string" },
    fim: { type: "string" }, limpar: { type: "boolean", default: false }
} });
const minuto = 60000;
const dias = 7;

function gerarSemana(fim) {
    const inicio = fim - dias * 1440 * minuto;
    const picos = {
        rx: [[20, 45.6], [240, 75.4], [960, 118.8], [5760, 185.6]],
        tx: [[40, 18.9], [300, 36.2], [1080, 64.5], [4320, 92.4]]
    };
    let aleatorio = 20261130;
    const ruido = () => { aleatorio = (Math.imul(aleatorio, 1664525) + 1013904223) >>> 0; return aleatorio / 2 ** 32; };
    const amostras = [];
    let anterior = null;
    for (let t = inicio; t <= fim; t += minuto) {
        const idade = (fim - t) / minuto;
        if ((idade >= 7200 && idade < 7245) || (idade >= 3060 && idade < 3075)) continue;
        const hora = (new Date(t).getUTCHours() + 21) % 24;
        const movimento = Math.max(0, Math.sin((hora - 6) / 17 * Math.PI));
        let rx = 2.5 + 5.5 * movimento + ruido() * .6;
        let tx = .8 + 1.8 * movimento + ruido() * .3;
        for (const [direcao, eventos] of Object.entries(picos)) {
            for (const [quando, valor] of eventos) {
                const distancia = Math.abs(idade - quando);
                if (distancia <= 2) {
                    if (direcao === "rx") rx = valor * (1 - distancia * .2);
                    else tx = valor * (1 - distancia * .2);
                }
            }
        }
        const estado = idade >= 1800 && idade < 1803 ? "DOWN" : "UP";
        if (estado === "DOWN") { rx = 0; tx = 0; }
        const motivo = anterior === null || t - anterior > minuto ? "PRIMEIRA_LEITURA"
            : idade === 2500 ? "CONTADOR_REINICIADO" : null;
        amostras.push({ t, inicio: motivo ? null : t - minuto, motivo, estado,
            bytesRx: motivo ? null : Math.round(rx * 7500000),
            bytesTx: motivo ? null : Math.round(tx * 7500000),
            errosRx: motivo ? null : idade === 180 ? 12 : 0,
            errosTx: motivo ? null : idade === 180 ? 2 : 0,
            descartesRx: motivo ? null : idade === 45 ? 5 : 0 });
        anterior = t;
    }
    const esperados = Object.fromEntries(Object.entries({ "1h": 60, "6h": 360, "24h": 1440, "7d": 10080 }).map(([periodo, minutos]) => [periodo,
        Object.fromEntries(Object.entries(picos).map(([direcao, eventos]) => {
            const [idade, valor] = eventos.filter(([idade]) => idade < minutos).reduce((a, b) => a[1] > b[1] ? a : b);
            return [direcao, { valor, instante: new Date(fim - idade * minuto).toISOString() }];
        }))]));
    return { inicio, amostras, esperados };
}

async function executar() {
    if (![values.empresa, values.maquina].every(v => /^[1-9]\d*$/.test(v || "") && Number.isSafeInteger(Number(v)))) {
        throw new Error("Informe --empresa e --maquina com identificadores positivos.");
    }
    if (!["DB_HOST", "DB_USER", "DB_PASSWORD", "DB_DATABASE"].every(k => process.env[k])) {
        throw new Error("Informe a conexão do banco de demonstração nas variáveis DB_*.");
    }
    const fim = values.fim ? Date.parse(values.fim) : Math.floor(Date.now() / minuto) * minuto - minuto;
    if ((values.fim && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(values.fim))
        || !Number.isFinite(fim) || fim > Date.now() || fim % minuto) throw new Error("--fim deve ser um instante passado em UTC, alinhado ao minuto.");
    const config = { host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306),
        user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE,
        timezone: "Z", supportBigNumbers: true, bigNumberStrings: true };
    if (process.env.DB_SERVER_PUBLIC_KEY) config.serverPublicKey = fs.readFileSync(process.env.DB_SERVER_PUBLIC_KEY);
    const conexao = await mysql.createConnection(config);
    try {
        await conexao.query("SET time_zone = '+00:00'");
        await conexao.beginTransaction();
        const [configuracoes] = await conexao.execute(`SELECT cm.id, cm.componentes_id, cm.disponibilidade, m.macAddress
            FROM configuracao_maquina cm JOIN maquina m ON m.id = cm.maquina_captura_id
            JOIN componentes c ON c.id = cm.componentes_id
            WHERE m.id = ? AND m.fkEmpresa = ? AND c.nome = 'Rede'
            ORDER BY cm.data_hora DESC, cm.id DESC LIMIT 1`, [values.maquina, values.empresa]);
        const configuracao = configuracoes[0];
        if (configuracao?.disponibilidade !== 1) throw new Error("A máquina precisa ter uma configuração de Rede habilitada nesta empresa.");
        const [existentes] = await conexao.execute(`SELECT COUNT(*) AS total FROM captura
            WHERE maquina_id = ? AND componentes_id = ?`, [values.maquina, configuracao.componentes_id]);
        if (Number(existentes[0].total) && !values.limpar) throw new Error("Já existem capturas de rede. Use --limpar apenas no banco de demonstração.");
        if (values.limpar) {
            await conexao.execute(`DELETE ha FROM historico_alerta ha
                JOIN captura cp ON cp.id IN (ha.maquina_captura_id, ha.componentes_captura_id)
                WHERE cp.maquina_id = ? AND cp.componentes_id = ?`, [values.maquina, configuracao.componentes_id]);
            await conexao.execute("DELETE FROM captura WHERE maquina_id = ? AND componentes_id = ?", [values.maquina, configuracao.componentes_id]);
        }
        const { inicio, amostras, esperados } = gerarSemana(fim);
        let basicas = 0, sinais = 0;
        for (let i = 0; i < amostras.length; i += 400) {
            const grupo = amostras.slice(i, i + 400);
            const detalhes = grupo.flatMap(a => {
                const valores = [
                    ["Coletado - eth0", a.t, "epoch_ms", a.motivo],
                    ["Estado - eth0", a.estado === "UP" ? 1 : 2, "estado", a.estado]
                ];
                if (!a.motivo) valores.push(
                    ["Inicio - eth0", a.inicio, "epoch_ms", null],
                    ["Duracao - eth0", 60000000000, "ns", null],
                    ["RX bytes - eth0", a.bytesRx, "bytes", null],
                    ["TX bytes - eth0", a.bytesTx, "bytes", null],
                    ["RX erros - eth0", a.errosRx, "eventos", null],
                    ["TX erros - eth0", a.errosTx, "eventos", null],
                    ["RX drops - eth0", a.descartesRx, "eventos", null]
                );
                return valores.filter(([, valor]) => valor !== null).map(([tipo, valor, unidade, descricao]) =>
                    [tipo, valor, new Date(a.t), unidade, values.maquina, configuracao.componentes_id,
                        configuracao.id, configuracao.id, descricao]);
            });
            await conexao.query(`INSERT INTO captura
                (tipo, valor, data_hora, unidade_medida, maquina_id, componentes_id,
                configuracao_maquina_maquina_id, configuracao_maquina_componentes_id, descricao) VALUES ?`, [detalhes]);
            const taxas = grupo.filter(a => !a.motivo).flatMap(a => [["Download - eth0", a.bytesRx], ["Upload - eth0", a.bytesTx]]
                .map(([tipo, bytes]) => [tipo, bytes / 7500000, new Date(a.t), "Mbps", values.maquina,
                    configuracao.componentes_id, configuracao.id, configuracao.id]));
            if (taxas.length) await conexao.query(`INSERT INTO captura
                (tipo, valor, data_hora, unidade_medida, maquina_id, componentes_id,
                configuracao_maquina_maquina_id, configuracao_maquina_componentes_id) VALUES ?`, [taxas]);
            basicas += taxas.length;
            const extras = grupo.flatMap(a => {
                const idade = (fim - a.t) / minuto;
                const pressao = idade >= 180 && idade <= 185;
                const metricas = [
                    ["TCP ESTABLISHED", a.estado === "DOWN" ? 0 : 12 + Math.floor((a.bytesRx || 0) / 10000000), "conexoes"],
                    ["TCP SYN-RECV", pressao ? (186 - idade) * 120 : 0, "conexoes"],
                    ["TCP ListenDrops", idade === 180 ? 25 : 0, "eventos"],
                    ["TCP ListenOverflows", idade === 180 ? 7 : 0, "eventos"],
                    ["TCP SyncookiesSent", idade === 180 ? 128 : 0, "eventos"]
                ];
                if (!a.motivo) {
                    metricas.push(["RX pps - eth0", a.bytesRx / (pressao ? 64 : 1024) / 60, "pps"],
                        ["TX pps - eth0", a.bytesTx / 1024 / 60, "pps"]);
                }
                return metricas.map(([tipo, valor, unidade]) => [tipo, valor, new Date(a.t), unidade,
                    values.maquina, configuracao.componentes_id, configuracao.id, configuracao.id]);
            });
            if (extras.length) await conexao.query(`INSERT INTO captura
                (tipo, valor, data_hora, unidade_medida, maquina_id, componentes_id,
                configuracao_maquina_maquina_id, configuracao_maquina_componentes_id) VALUES ?`, [extras]);
            sinais += extras.length;
        }
        await conexao.commit();
        console.log(JSON.stringify({ origem: "DADOS_SIMULADOS", empresa: Number(values.empresa), maquina: Number(values.maquina),
            interface: "eth0", inicio: new Date(inicio).toISOString(), fim: new Date(fim).toISOString(), passoSegundos: 60,
            capturasAmpliadas: amostras.length, capturasBasicas: basicas, capturasSinais: sinais, picos: esperados }, null, 2));
    } catch (erro) {
        await conexao.rollback();
        throw erro;
    } finally {
        await conexao.end();
    }
}

executar().catch(erro => { console.error(erro.message); process.exitCode = 1; });
