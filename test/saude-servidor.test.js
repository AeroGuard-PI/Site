const test = require("node:test");
const assert = require("node:assert/strict");
const {
  calcularEta80Min,
  calcularEta100Min,
  calcularDescontoRecurso,
  calcularSaudeServidor
} = require("../public/js/insights-valiosos.js");

test("SRV-GATEWAY-02 com CPU 86.1% cronica 562m resulta em nota 40 e faixa danger", () => {
  const gateway = {
    id: 5,
    hostname: "SRV-GATEWAY-02",
    estado: "RISCO_ALTO",
    componente_principal: "CPU",
    exposicao_24h: { minutos_em_risco: 562, pico_24h: 87.7 },
    recursos: {
      CPU: { uso_atual: 86.1, taxa_hora: -0.05, minutos_restantes: 0, estado: "RISCO_ALTO" },
      "Memória": { uso_atual: 63.9, taxa_hora: 0.0, minutos_restantes: null, estado: "SAUDAVEL" },
      Disco: { uso_atual: 48.1, taxa_hora: 0.0, minutos_restantes: null, estado: "SAUDAVEL" }
    }
  };

  const saude = calcularSaudeServidor(gateway);

  assert.equal(saude.nota, 40);
  assert.equal(saude.faixa, "danger");
  assert.equal(saude.rotulo, "Crítico");
  assert.equal(saude.descontos.CPU.desconto, 60);
  assert.equal(saude.descontos["Memória"].desconto, 0);
  assert.equal(saude.descontos.Disco.desconto, 0);
});

test("henrique-ThinkPad-T14-Gen-3 com Disco 89% cronico e RAM ETA 375m resulta em nota 30", () => {
  const thinkpad = {
    id: 2,
    hostname: "henrique-ThinkPad-T14-Gen-3",
    estado: "RISCO_ALTO",
    componente_principal: "Disco",
    exposicao_24h: { minutos_em_risco: 679, pico_24h: 98.8 },
    recursos: {
      CPU: { uso_atual: 8.6, taxa_hora: 3.9, minutos_restantes: 1097, estado: "SAUDAVEL" },
      "Memória": { uso_atual: 46.0, taxa_hora: 5.4, minutos_restantes: 375, estado: "ATENCAO" },
      Disco: { uso_atual: 89.0, taxa_hora: -0.1, minutos_restantes: 0, estado: "RISCO_ALTO" }
    }
  };

  const saude = calcularSaudeServidor(thinkpad);

  assert.equal(saude.nota, 30);
  assert.equal(saude.faixa, "danger");
  assert.equal(saude.descontos.Disco.desconto, 60);
  assert.equal(saude.descontos["Memória"].desconto, 10);
  assert.equal(saude.descontos.CPU.desconto, 0);
});

test("SRV-BAGGAGE-01 com RAM 76.3% estavel resulta em nota 75 e cai para 50 se ETA <= 2h", () => {
  const baggage = {
    id: 4,
    hostname: "SRV-BAGGAGE-01",
    estado: "SAUDAVEL",
    componente_principal: "Memória",
    exposicao_24h: { minutos_em_risco: 0, pico_24h: 77.0 },
    recursos: {
      CPU: { uso_atual: 20.0, taxa_hora: 0.0, minutos_restantes: null, estado: "SAUDAVEL" },
      "Memória": { uso_atual: 76.3, taxa_hora: 0.05, minutos_restantes: null, estado: "SAUDAVEL" },
      Disco: { uso_atual: 30.0, taxa_hora: 0.0, minutos_restantes: null, estado: "SAUDAVEL" }
    }
  };

  const saudeEstavel = calcularSaudeServidor(baggage);
  assert.equal(saudeEstavel.nota, 75);
  assert.equal(saudeEstavel.faixa, "warning");
  assert.equal(saudeEstavel.rotulo, "Atenção");

  baggage.recursos["Memória"].minutos_restantes = 45;
  baggage.recursos["Memória"].taxa_hora = 4.9;
  baggage.recursos["Memória"].estado = "RISCO_ALTO";

  const saudeRampa = calcularSaudeServidor(baggage);
  assert.equal(saudeRampa.nota, 50);
  assert.equal(saudeRampa.faixa, "danger");
});

test("estresse combinado LAX 2014 com CPU 72% e RAM 74% estaveis derruba nota para 50 (danger)", () => {
  const lax = {
    id: 9,
    hostname: "SRV-LAX-SIM",
    estado: "SAUDAVEL",
    componente_principal: "Memória",
    exposicao_24h: { minutos_em_risco: 0 },
    recursos: {
      CPU: { uso_atual: 72.0, taxa_hora: 0.0, minutos_restantes: null, estado: "SAUDAVEL" },
      "Memória": { uso_atual: 74.0, taxa_hora: 0.0, minutos_restantes: null, estado: "SAUDAVEL" },
      Disco: { uso_atual: 35.0, taxa_hora: 0.0, minutos_restantes: null, estado: "SAUDAVEL" }
    }
  };

  const saude = calcularSaudeServidor(lax);
  assert.equal(saude.nota, 50);
  assert.equal(saude.faixa, "danger");
});

test("SEM_SINAL e CALIBRANDO retornam nota null e rotulo adequado", () => {
  const semSinal = { id: 1, hostname: "DESKTOP-OP-01", estado: "SEM_SINAL", recursos: {} };
  const calibrando = { id: 12, hostname: "SRV-NEW-01", estado: "CALIBRANDO", recursos: {} };

  const resSemSinal = calcularSaudeServidor(semSinal);
  const resCalibrando = calcularSaudeServidor(calibrando);

  assert.equal(resSemSinal.nota, null);
  assert.equal(resSemSinal.faixa, "neutral");
  assert.equal(resSemSinal.rotulo, "Sem sinal");

  assert.equal(resCalibrando.nota, null);
  assert.equal(resCalibrando.faixa, "neutral");
  assert.equal(resCalibrando.rotulo, "Calibrando");
});

test("nota trava no piso zero quando varios recursos estao >= 90%", () => {
  const critico = {
    id: 99,
    hostname: "SRV-COLAPSO",
    estado: "RISCO_ALTO",
    componente_principal: "CPU",
    exposicao_24h: { minutos_em_risco: 120 },
    recursos: {
      CPU: { uso_atual: 95.0, taxa_hora: 2.0, estado: "RISCO_ALTO" },
      "Memória": { uso_atual: 92.0, taxa_hora: 1.5, estado: "RISCO_ALTO" },
      Disco: { uso_atual: 91.0, taxa_hora: 0.5, estado: "RISCO_ALTO" }
    }
  };

  const saude = calcularSaudeServidor(critico);
  assert.equal(saude.nota, 0);
  assert.equal(saude.faixa, "danger");
});

test("calcularEta80Min e calcularEta100Min derivam prazo pela taxa quando necessario", () => {
  assert.equal(calcularEta80Min({ uso_atual: 60, taxa_hora: 10, minutos_restantes: null }), 120);
  assert.equal(calcularEta80Min({ uso_atual: 85, taxa_hora: 5, minutos_restantes: 0 }), null);
  assert.equal(calcularEta100Min({ uso_atual: 85, taxa_hora: 5 }), 180);
  assert.equal(calcularEta100Min({ uso_atual: 75, taxa_hora: 5 }), null);

  const rec = calcularDescontoRecurso({ uso_atual: 85, taxa_hora: 1.0, estado: "RISCO_ALTO" }, false);
  assert.equal(rec.eta100Min, 900);
  assert.equal(rec.desconto, 60);
});
