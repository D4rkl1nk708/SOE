import { describe, expect, it } from "vitest";
import {
  EXAM_AREA_LABELS,
  examAreaForDiscipline,
  groupByExamArea,
  orderExamBluePrint,
} from "../shared/examAreas";

// Seis disciplinas reais do blueprint do SOE (as usadas na geração do simulado).
const BLUEPRINT = [
  "Língua Portuguesa",
  "Raciocínio Lógico",
  "Informática Básica",
  "Direito Administrativo",
  "Direito Constitucional",
  "Contabilidade Geral",
];

function items() {
  return BLUEPRINT.map((name, index) => ({
    disciplineId: index + 1,
    disciplineName: name,
  }));
}

describe("heurística de áreas do caderno", () => {
  it("manda as disciplinas básicas para CONHECIMENTOS GERAIS", () => {
    expect(examAreaForDiscipline("Língua Portuguesa")).toBe("geral");
    expect(examAreaForDiscipline("Português")).toBe("geral");
    expect(examAreaForDiscipline("Raciocínio Lógico")).toBe("geral");
    expect(examAreaForDiscipline("Raciocínio Lógico-Matemático")).toBe("geral");
    expect(examAreaForDiscipline("Inglês")).toBe("geral");
    expect(examAreaForDiscipline("Língua Inglesa")).toBe("geral");
    expect(examAreaForDiscipline("Informática Básica")).toBe("geral");
    expect(examAreaForDiscipline("Noções de Informática")).toBe("geral");
  });

  it("manda o resto para CONHECIMENTOS ESPECÍFICOS", () => {
    expect(examAreaForDiscipline("Direito Administrativo")).toBe("especifico");
    expect(examAreaForDiscipline("Direito Constitucional")).toBe("especifico");
    expect(examAreaForDiscipline("Contabilidade Geral")).toBe("especifico");
    expect(examAreaForDiscipline("Direito Processual Civil")).toBe(
      "especifico",
    );
    expect(examAreaForDiscipline("Auditoria")).toBe("especifico");
  });

  it("rotula as áreas em caixa alta", () => {
    expect(EXAM_AREA_LABELS.geral).toBe("CONHECIMENTOS GERAIS");
    expect(EXAM_AREA_LABELS.especifico).toBe("CONHECIMENTOS ESPECÍFICOS");
  });

  it("agrupa os 6 nomes reais na ordem gerais → específicos", () => {
    const groups = groupByExamArea(items());

    expect(groups.map((group) => group.area)).toEqual(["geral", "especifico"]);
    expect(groups[0].disciplines.map((d) => d.name)).toEqual([
      "Língua Portuguesa",
      "Raciocínio Lógico",
      "Informática Básica",
    ]);
    expect(groups[1].disciplines.map((d) => d.name)).toEqual([
      "Direito Administrativo",
      "Direito Constitucional",
      "Contabilidade Geral",
    ]);
  });

  it("mantém a ordem de aparição dentro da área e não duplica disciplina", () => {
    const groups = groupByExamArea([
      { disciplineId: 7, disciplineName: "Direito Penal" },
      { disciplineId: 2, disciplineName: "Raciocínio Lógico" },
      { disciplineId: 7, disciplineName: "Direito Penal" },
      { disciplineId: 3, disciplineName: "Informática Básica" },
    ]);

    expect(groups.map((group) => group.area)).toEqual(["geral", "especifico"]);
    expect(groups[0].disciplines.map((d) => d.name)).toEqual([
      "Raciocínio Lógico",
      "Informática Básica",
    ]);
    expect(groups[1].disciplines.map((d) => d.name)).toEqual(["Direito Penal"]);
    expect(groups[1].disciplines[0].items).toHaveLength(2);
  });

  it("imprime só a área existente quando o simulado tem uma só", () => {
    const onlySpecific = groupByExamArea([
      { disciplineId: 1, disciplineName: "Direito Administrativo" },
    ]);
    expect(onlySpecific).toHaveLength(1);
    expect(onlySpecific[0].area).toBe("especifico");

    const onlyBasic = groupByExamArea([
      { disciplineId: 1, disciplineName: "Língua Portuguesa" },
    ]);
    expect(onlyBasic).toHaveLength(1);
    expect(onlyBasic[0].area).toBe("geral");
  });

  it("sobe as disciplinas básicas para o topo do blueprint impresso", () => {
    const ordered = orderExamBluePrint(
      BLUEPRINT.map((disciplineName, index) => ({
        disciplineId: index + 1,
        disciplineName,
        count: 4,
      })),
    );

    expect(ordered.map((item) => item.disciplineName)).toEqual([
      "Língua Portuguesa",
      "Raciocínio Lógico",
      "Informática Básica",
      "Direito Administrativo",
      "Direito Constitucional",
      "Contabilidade Geral",
    ]);
  });
});
