import {
  drawBank,
  emptyFilter,
  isCertoErrado,
  loadAllBankQuestions,
  mapQuestionToTopic,
  type BankQuestion,
} from "@/components/question-bank/bankApi";
import { isCorrectAnswer } from "@shared/questionBank";

export async function drawTopicBankQuestions(
  topic: { id: number; name: string; disciplineId: number },
  discipline: { id: number; name: string },
  count: number,
): Promise<BankQuestion[]> {
  const questions = await loadAllBankQuestions();
  const ids = questions
    .filter(
      (question) =>
        mapQuestionToTopic(question, [discipline], [topic])?.topicId ===
        topic.id,
    )
    .map((question) => question.id);
  return ids.length ? drawBank({ ...emptyFilter(), onlyIds: ids }, count) : [];
}

export function toBankPracticeQuestion(question: BankQuestion) {
  const alternatives = isCertoErrado(question)
    ? [
        { letter: "C", text: "Certo" },
        { letter: "E", text: "Errado" },
      ]
    : question.alternativas.map(({ letra, texto }) => ({
        letter: letra,
        text: texto,
      }));
  return {
    id: `base:${question.id}`,
    statement: [question.textoApoio, question.enunciado]
      .filter(Boolean)
      .join("\n\n"),
    alternatives,
    correctAnswer: alternatives.find((item) =>
      isCorrectAnswer(question, item.letter),
    )?.letter,
  };
}
