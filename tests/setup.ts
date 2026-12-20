import { configure } from "@testing-library/dom";

/**
 * O waitFor padrão espera 1 s. Na suíte completa (203 arquivos, imports
 * pesados de router/storage/localDb disputando CPU), um render assíncrono
 * correto passava desse teto de forma aleatória e o teste caía por timeout
 * mesmo passando isolado. A asserção continua a mesma; só o tempo de espera
 * pelo estado final sobe, ainda bem abaixo do testTimeout de 20 s.
 */
configure({ asyncUtilTimeout: 5_000 });
