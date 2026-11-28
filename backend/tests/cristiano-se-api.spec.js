import request from "supertest";
import { expect } from "chai";

const BASE_URL = process.env.API_URL || "http://localhost:4000/api/v1";
const api = request(BASE_URL);

describe("PT-CSSE-001 | Suíte Automatizada de Backend (Supertest + Mocha + Chai)", () => {
  let catMaterialId;
  let materialId;
  let servicoId;
  let clienteId;
  let imovelId;
  let tecnicoId;
  let orcamentoId;
  let tokenPublico;
  let osId;

  before(async () => {
    await api.get("/health").expect(200);
    const [tecs, srvs] = await Promise.all([
      api.get("/tecnicos").expect(200),
      api.get("/servicos").expect(200),
    ]);
    tecnicoId = tecs.body.find((t) => t.especialidade !== "Gestão")._id;
    servicoId = srvs.body[0]._id; // SRV-001: Instalação de Tomada 20A (R$ 95, 60min)
  });

  // =========================================================================
  // CENÁRIOS POSITIVOS (CT-001 a CT-016)
  // =========================================================================
  describe("Cenários Positivos - Fluxos Principais e Regras de Negócio", () => {
    it("CT-001 [RF-01]: Deve cadastrar categoria válida de material", async () => {
      const res = await api
        .post("/categorias")
        .send({ nome: "Automação Residencial QA", tipo: "MATERIAL" })
        .expect(201);

      expect(res.body._id).to.exist;
      expect(res.body.nome).to.equal("Automação Residencial QA");
      expect(res.body.tipo).to.equal("MATERIAL");
      catMaterialId = res.body._id;
    });

    it("CT-002 [RF-01]: Deve cadastrar material com dados válidos e associar categoria", async () => {
      const res = await api
        .post("/materiais")
        .send({
          categoria_id: catMaterialId,
          sku: "MAT-QA-750V",
          nome: "Cabo Flexível 750V 2,5mm² QA",
          unidade_medida: "M",
          preco_custo: 4.5,
          preco_venda: 9.0,
          especificacoes: { isolacao: "750V", secao: "2.5mm" },
        })
        .expect(201);

      expect(res.body.sku).to.equal("MAT-QA-750V");
      expect(res.body.ativo).to.equal(true);
      materialId = res.body._id;
    });

    it("CT-003 [RF-02]: Deve cadastrar cliente PF com imóvel principal associado", async () => {
      const cpfUnico = String(Date.now()).slice(0, 11);
      const res = await api
        .post("/clientes")
        .send({
          tipo_pessoa: "PF",
          nome_razao_social: "Roberto Almeida QA",
          cpf_cnpj: cpfUnico,
          telefone_whatsapp: "11988887777",
          email: "roberto.qa@example.com",
          imovel: {
            apelido_local: "Casa Principal",
            tipo_imovel: "RESIDENCIAL",
            endereco: {
              cep: "01001000",
              logradouro: "Praça da Sé",
              numero: "10",
              bairro: "Sé",
              cidade: "São Paulo",
              uf: "SP",
            },
          },
        })
        .expect(201);

      clienteId = res.body._id;

      const ficha = await api.get(`/clientes/${clienteId}`).expect(200);
      expect(ficha.body.imoveis).to.have.lengthOf(1);
      expect(ficha.body.imoveis[0].apelido_local).to.equal("Casa Principal");
      imovelId = ficha.body.imoveis[0]._id;
    });

    it("CT-004 [RF-02]: Deve cadastrar segundo imóvel para cliente existente", async () => {
      await api
        .post(`/clientes/${clienteId}/imoveis`)
        .send({
          apelido_local: "Casa de Praia",
          tipo_imovel: "RESIDENCIAL",
          endereco: { cidade: "Santos", uf: "SP" },
        })
        .expect(201);

      const ficha = await api.get(`/clientes/${clienteId}`).expect(200);
      expect(ficha.body.imoveis).to.have.lengthOf(2);
    });

    it("CT-005 [RF-03]: Deve atualizar e consultar a ficha técnica elétrica do imóvel", async () => {
      const fichaTecnica = {
        padrao_entrada: "BIFASICO",
        tensao_rede: "127V_220V",
        disjuntor_geral: { amperagem: 63, curva: "C" },
        sistema_aterramento: { possui_aterramento: true, esquema: "TN-S", possui_idr: true, possui_dps: true },
        localizacao_qdc: "Corredor interno",
      };

      const res = await api
        .patch(`/imoveis/${imovelId}/ficha-tecnica`)
        .send(fichaTecnica)
        .expect(200);

      expect(res.body.ficha_tecnica.padrao_entrada).to.equal("BIFASICO");
      expect(res.body.ficha_tecnica.sistema_aterramento.possui_idr).to.equal(true);
    });

    it("CT-008, CT-010, CT-011 [RF-05, RF-07, RF-08]: Deve criar orçamento separando material do cliente e abatendo visita", async () => {
      const res = await api
        .post("/orcamentos")
        .send({
          cliente_id: clienteId,
          imovel_id: imovelId,
          titulo_projeto: "Reforma Elétrica Cozinha QA",
          modalidade_material: "MISTO",
          taxa_visita: 60,
          abater_taxa_visita: true,
          desconto_valor: 10,
          itens: [
            { ambiente: "Cozinha", tipo: "SERVICO", referencia_id: servicoId, quantidade: 2, cobrar_do_cliente: true }, // 2 * 95 = 190
            { ambiente: "Cozinha", tipo: "MATERIAL", referencia_id: materialId, quantidade: 5, cobrar_do_cliente: true }, // 5 * 9 = 45
            { ambiente: "Cozinha", tipo: "MATERIAL", referencia_id: materialId, quantidade: 10, cobrar_do_cliente: false }, // Lista cliente = 0
          ],
        })
        .expect(201);

      expect(res.body.status).to.equal("RASCUNHO");
      expect(res.body.subtotal_servicos).to.equal(190);
      expect(res.body.subtotal_materiais).to.equal(45);
      // Total: 190 + 45 + 60 (visita) - 60 (abatimento) - 10 (desconto) = 225
      expect(res.body.valor_total).to.equal(225);

      orcamentoId = res.body._id;
      tokenPublico = res.body.token_aprovacao_publica;
    });

    it("CT-009 [RF-06, RF-17]: Deve expandir kit inteligente proporcional e calcular duração na OS", async () => {
      const novaOs = await api
        .post("/os")
        .send({ cliente_id: clienteId, imovel_id: imovelId, status: "ORCAMENTO" })
        .expect(201);

      // SRV-001 (60 min, R$ 95) com quantidade 3 -> duração 180 min + materiais padrão * 3
      const res = await api
        .post(`/os/${novaOs.body._id}/itens`)
        .send({ tipo: "SERVICO", referencia_id: servicoId, quantidade: 3 })
        .expect(200);

      expect(res.body.duracao_sugerida_minutos).to.equal(180);
      expect(res.body.os.itens).to.have.lengthOf(3);
      expect(res.body.os.itens[1].quantidade).to.equal(3); // 1 tomada * 3
      expect(res.body.os.itens[2].quantidade).to.equal(9); // 3m cabo * 3
    });

    it("CT-012 [RF-09]: Deve gerar PDF válido do orçamento", async () => {
      const res = await api.get(`/orcamentos/${orcamentoId}/pdf`).expect(200);
      expect(res.headers["content-type"]).to.equal("application/pdf");
      expect(res.body.length).to.be.greaterThan(500);
    });

    it("CT-013 [RF-10]: Deve aprovar orçamento publicamente usando token válido", async () => {
      const res = await api
        .post(`/orcamentos/publico/${tokenPublico}/aprovar`)
        .expect(200);

      expect(res.body.status).to.equal("APROVADO");
    });

    it("CT-014 [RF-11]: Deve converter orçamento aprovado em Ordem de Serviço preservando itens e valores", async () => {
      const res = await api
        .post(`/orcamentos/${orcamentoId}/converter-os`)
        .expect(201);

      expect(res.body.os.orcamento_id).to.equal(orcamentoId);
      expect(res.body.os.valor_total).to.equal(225);
      expect(res.body.os.itens).to.have.lengthOf(3);
      osId = res.body.os._id;
    });

    it("CT-016 [RF-15, RF-16]: Deve agendar OS para técnico disponível sem conflito", async () => {
      const res = await api
        .post("/agenda")
        .send({
          os_id: osId,
          tecnico_id: tecnicoId,
          data_inicio: "2026-12-20T09:00:00.000Z",
          data_fim: "2026-12-20T11:00:00.000Z",
          observacoes: "Agendamento CT-016",
        })
        .expect(201);

      expect(res.body._id).to.exist;
    });

    it("CT-015 [RF-12, RF-13, RF-14]: Deve iniciar e finalizar OS com checklist NR-10 completo, laudo e assinaturas", async () => {
      const checklistNR10 = {
        circuito_desenergizado: true,
        bloqueio_etiquetagem: true,
        ausencia_tensao_testada: true,
        epis_verificados: true,
        nivel_tensao: "220V",
      };

      await api.post(`/os/${osId}/iniciar`).send({ checklist_nr10: checklistNR10 }).expect(200);

      const fim = await api
        .post(`/os/${osId}/finalizar`)
        .send({
          checklist_nr10: checklistNR10,
          laudo_tecnico: "Quadros e circuitos testados conforme NBR 5410.",
          assinatura_tecnico_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA",
          assinatura_cliente_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA",
        })
        .expect(200);

      expect(fim.body.ordem_servico.status).to.equal("CONCLUIDA");
      expect(fim.body.ordem_servico.concluida_at).to.exist;

      const pdfOs = await api.get(`/os/${osId}/pdf`).expect(200);
      expect(pdfOs.headers["content-type"]).to.equal("application/pdf");
    });
  });

  // =========================================================================
  // CENÁRIOS NEGATIVOS & VALIDAÇÕES DE BORDA (CT-017 a CT-028)
  // =========================================================================
  describe("Cenários Negativos - Bloqueios, Limites e Segurança", () => {
    it("CT-017 [RF-01]: Deve rejeitar material com unidade_medida fora do enum", async () => {
      const res = await api
        .post("/materiais")
        .send({ nome: "Material Inválido", unidade_medida: "LITRO", preco_venda: 10 })
        .expect(400);

      expect(res.body.erro).to.include("unidade_medida");
    });

    it("CT-018 [RF-02, RF-20]: Deve impedir cadastro de cliente com CPF/CNPJ duplicado", async () => {
      const doc = "99988877766";
      await api.post("/clientes").send({ tipo_pessoa: "PF", nome_razao_social: "Cliente A", cpf_cnpj: doc }).expect(201);

      const res = await api
        .post("/clientes")
        .send({ tipo_pessoa: "PF", nome_razao_social: "Cliente B", cpf_cnpj: doc })
        .expect(400);

      expect(res.body.erro).to.match(/E11000|duplicate/i);
    });

    it("CT-020 [RF-05 - AVL]: Desconto excessivo ou valores negativos não devem gerar total negativo", async () => {
      const res = await api
        .post("/orcamentos")
        .send({
          titulo_projeto: "Teste Limite Zero",
          desconto_valor: 5000,
          itens: [{ tipo: "SERVICO", referencia_id: servicoId, quantidade: 1 }],
        })
        .expect(201);

      expect(res.body.valor_total).to.equal(0);
    });

    it("CT-022 [RF-10, RF-20]: Deve rejeitar aprovação pública com token inexistente", async () => {
      const res = await api
        .post("/orcamentos/publico/token-falso-0000/aprovar")
        .expect(404);

      expect(res.body.erro).to.equal("Token inválido");
    });

    it("CT-023 [RF-11]: Deve impedir conversão de orçamento sem cliente/imóvel associados", async () => {
      const orc = await api
        .post("/orcamentos")
        .send({ titulo_projeto: "Orçamento Avulso", cliente_avulso: { nome: "Avulso" } })
        .expect(201);

      const res = await api
        .post(`/orcamentos/${orc.body._id}/converter-os`)
        .expect(422);

      expect(res.body.error).to.match(/Associe cliente e imóvel/i);
    });

    it("CT-024 [RF-13]: Deve bloquear finalização e conclusão de OS sem checklist NR-10 completo", async () => {
      const os = await api
        .post("/os")
        .send({ cliente_id: clienteId, imovel_id: imovelId, status: "EM_ANDAMENTO" })
        .expect(201);

      // Tentativa via /finalizar com EPIs = false
      const resFin = await api
        .post(`/os/${os.body._id}/finalizar`)
        .send({
          checklist_nr10: {
            circuito_desenergizado: true,
            bloqueio_etiquetagem: true,
            ausencia_tensao_testada: true,
            epis_verificados: false,
          },
        })
        .expect(422);

      expect(resFin.body.erro).to.match(/Checklist NR-10 obrigatório/i);

      // Tentativa via PATCH /status = CONCLUIDA
      const resPatch = await api
        .patch(`/os/${os.body._id}/status`)
        .send({ status: "CONCLUIDA" })
        .expect(422);

      expect(resPatch.body.erro).to.match(/sem checklist NR-10/i);
    });

    it("CT-025 e CT-026 [RF-16 - AVL]: Deve impedir agendamento e reagendamento em horário conflitante", async () => {
      const os = await api
        .post("/os")
        .send({ cliente_id: clienteId, imovel_id: imovelId, status: "AGENDADA" })
        .expect(201);

      // Cria agendamento livre das 14:00 às 16:00
      const agLivre = await api
        .post("/agenda")
        .send({
          os_id: os.body._id,
          tecnico_id: tecnicoId,
          data_inicio: "2026-12-20T14:00:00.000Z",
          data_fim: "2026-12-20T16:00:00.000Z",
        })
        .expect(201);

      // CT-025: Tenta agendar sobrepondo o slot das 09:00-11:00 criado no CT-016
      const conflito = await api
        .post("/agenda")
        .send({
          os_id: os.body._id,
          tecnico_id: tecnicoId,
          data_inicio: "2026-12-20T10:30:00.000Z",
          data_fim: "2026-12-20T12:00:00.000Z",
        })
        .expect(400);

      expect(conflito.body.erro).to.match(/Conflito de agenda/i);

      // CT-026: Tenta reagendar o slot das 14:00 para colidir com o das 09:00-11:00
      const reagendarConflito = await api
        .patch(`/agenda/${agLivre.body._id}/reagendar`)
        .send({
          data_inicio: "2026-12-20T09:30:00.000Z",
          data_fim: "2026-12-20T11:30:00.000Z",
        })
        .expect(400);

      expect(reagendarConflito.body.erro).to.match(/Conflito de agenda/i);
    });

    it("CT-027 [RF-15, RF-16 - AVL]: Deve rejeitar agendamento com data_fim anterior ou igual a data_inicio", async () => {
      const os = await api
        .post("/os")
        .send({ cliente_id: clienteId, imovel_id: imovelId, status: "AGENDADA" })
        .expect(201);

      const res = await api
        .post("/agenda")
        .send({
          os_id: os.body._id,
          tecnico_id: tecnicoId,
          data_inicio: "2026-12-21T15:00:00.000Z",
          data_fim: "2026-12-21T14:00:00.000Z",
        })
        .expect(400);

      expect(res.body.erro).to.match(/Intervalo inválido/i);
    });

    it("CT-028 [RF-02, RF-20]: Deve retornar 404 ao consultar cliente inexistente com ObjectId válido", async () => {
      await api.get("/clientes/507f1f77bcf86cd799439011").expect(404);
    });
  });
});