const letters = "ABCDEFGHIJ";

function multipleChoiceTest({ id, category, question, options, answer, sourceId }) {
  return {
    id: `mmlu-pro-${id}`,
    category,
    sourceId,
    prompt: `${question}\n\n${options.map((option, index) => `${letters[index]}. ${option}`).join("\n")}\n\nAnswer with only the letter of the best option.`,
    scoring: { type: "choice", answer },
  };
}

export const BUILT_IN_BENCHMARK_SUITES = [
  {
    id: "mmlu-pro-cross-domain-v1",
    builtIn: true,
    generation: { maxTokens: 4096, reasoning: "on" },
    name: "MMLU-Pro · Cross-domain challenge",
    description:
      "Six exact-scored questions sampled from the official MMLU-Pro test split. This is a practical local challenge pack, not a substitute for the full 12,000-question official evaluation.",
    source: {
      name: "TIGER-Lab MMLU-Pro",
      url: "https://github.com/TIGER-AI-Lab/MMLU-Pro",
      dataset: "TIGER-Lab/MMLU-Pro",
      split: "test",
      snapshot: "retrieved 2026-08-25",
      license: "Apache-2.0",
    },
    tests: [
      multipleChoiceTest({
        id: 1284,
        category: "Law",
        sourceId: "ori_mmlu-professional_law",
        question:
          "A shopper purchased a can of sardines, which had been produced by a fish company. A short while later at home, the shopper was preparing a sardine sandwich when she opened the can and, to her astonishment, she saw a decomposed mouse. The shopper became nauseated and vomited upon seeing the mouse. After consulting her attorney, the shopper initiated a strict liability action against the company. At trial, the shopper presented into evidence the sardine can with the company's label, along with other corroborating evidence. The attorney representing the company objected to the introduction of the label on the can. The trial court should",
        options: [
          "overrule the objection, because the label is direct evidence of the company's responsibility.",
          "overrule the objection, because the label is the best evidence showing that the can was produced by the company.",
          "sustain the objection, because the company could not have foreseen the mouse in the can.",
          "sustain the objection, because the label does not prove the company's negligence.",
          "overrule the objection, as the label is the primary link between the product and the company.",
          "overrule the objection, because the label is self-authenticating.",
          "overrule the objection, because the label is a significant piece of evidence in strict liability cases.",
          "sustain the objection, because the shopper's proper cause of action is for infliction of emotional distress, not strict liability.",
          "sustain the objection, because the label is not a valid form of evidence.",
          "sustain the objection, because there is no corroborating evidence that the company placed the label on the can.",
        ],
        answer: "F",
      }),
      multipleChoiceTest({
        id: 3421,
        category: "Biology",
        sourceId: "stemez-Biology",
        question: "List and compare the tissues that support and hold together the other tissues of the body.",
        options: [
          "Endocrine tissue provides the main structural support for the body's tissues.",
          "Muscular tissue supports and holds together the body.",
          "Epithelial tissue holds the body together.",
          "Vascular tissue, which includes veins and arteries, is the main supportive tissue of the body.",
          "Nervous tissue is the main supporting structure.",
          "Reproductive tissue is the key structure for supporting and holding together the body.",
          "Connective tissue supports and holds together structures of the body and includes bone, cartilage, blood, and fibrous connective tissue.",
          "Lymphatic tissue is the sole tissue that supports and holds together other tissues of the body.",
          "Sensory tissue supports and binds all other tissues in the body.",
          "Adipose tissue is the primary tissue responsible for supporting and holding together the body.",
        ],
        answer: "G",
      }),
      multipleChoiceTest({
        id: 4430,
        category: "Chemistry",
        sourceId: "ori_mmlu-high_school_chemistry",
        question:
          "A stock solution of 12.0 M sulfuric acid is made available. What is the best procedure to make up 100. mL of 4.0 M sulfuric acid using the stock solution and water prior to mixing?",
        options: [
          "Add 67.7 mL of 12.0 M acid to the flask, and then dilute it with 33.3 mL of water.",
          "Add 33.3 mL of water to the flask, and then add 66.7 mL of 12.0 M acid.",
          "Add 40 mL of water to the flask, and then add 60 mL of 12.0 M acid.",
          "Add 60 mL of 12.0 M acid to the flask, and then dilute it with 40 mL of water.",
          "Add 50 mL of 12.0 M acid to the flask, and then dilute it with 50 mL of water.",
          "Add 25 mL of 12.0 M acid to the flask, and then dilute it with 75 mL of water.",
          "Add 67.7 mL of water to the flask, and then add 33.3 mL of 12.0 M acid.",
          "Add 80 mL of 12.0 M acid to the flask, and then dilute it with 20 mL of water.",
          "Add 75 mL of water to the flask, and then add 25 mL of 12.0 M acid.",
        ],
        answer: "G",
      }),
      multipleChoiceTest({
        id: 6464,
        category: "Health",
        sourceId: "ori_mmlu-clinical_knowledge",
        question: "If a blood unit has been out of refrigeration for longer than the accepted time limit, you should:",
        options: [
          "Use it for non-human transfusion purposes.",
          "Leave it to reach room temperature before administering.",
          "Refrigerate for a minimum of 12 hours and then administer it.",
          "Return it to the blood bank and inform them of why you have done so.",
          "Dispose of the contents in the sluice area, keeping the bag for record purposes.",
          "Use it immediately for the most critical patient.",
          "Discard it without notifying the blood bank.",
          "Freeze it to preserve it for later use.",
          "Return it to the refrigerator and use it within the next 24 hours.",
          "Transfuse it as soon as possible and annotate the patient's notes with the time of administration.",
        ],
        answer: "D",
      }),
      multipleChoiceTest({
        id: 8487,
        category: "Math",
        sourceId: "ori_mmlu-high_school_mathematics",
        question:
          "The base of a solid is the region bounded by x^2 = 4y and the line y = 2, and each plane section perpendicular to the y-axis is a square. The volume of the solid is",
        options: ["8", "32", "36", "28", "48", "44", "16", "40", "24", "20"],
        answer: "B",
      }),
      multipleChoiceTest({
        id: 9489,
        category: "Physics",
        sourceId: "scibench-thermo",
        question:
          "Approximately how many oxygen molecules arrive each second at the mitochondrion of an active person with a mass of 84 kg? Oxygen consumption is about 40 mL of O2 per minute per kilogram of body weight at T = 300 K and P = 1.00 atm. In an adult there are about 1.6 × 10^10 cells per kg body mass. Each cell contains about 800 mitochondria.",
        options: [
          "0.8 × 10^6",
          "0.97 × 10^6",
          "1.27 × 10^6",
          "0.5 × 10^6",
          "1.4 × 10^6",
          "1.77 × 10^6",
          "2.2 × 10^6",
          "2.5 × 10^6",
          "1.57 × 10^6",
          "1.0 × 10^7",
        ],
        answer: "C",
      }),
    ],
  },
  {
    id: "ifeval-strict-v1",
    builtIn: true,
    generation: { maxTokens: 4096, reasoning: "off" },
    name: "IFEval · Strict instruction following",
    description:
      "Five prompts from Google Research's IFEval with deterministic rule checks. Orbit scores every stated formatting constraint without an LLM judge.",
    source: {
      name: "Google Research IFEval",
      url: "https://github.com/google-research/google-research/tree/master/instruction_following_eval",
      dataset: "instruction_following_eval/data/input_data.jsonl",
      split: "public input data",
      snapshot: "retrieved 2026-08-25",
      license: "Apache-2.0",
    },
    tests: [
      {
        id: "ifeval-1005",
        category: "Instruction following",
        sourceId: "1005",
        prompt:
          "Write a resume for a fresh high school graduate who is seeking their first job. Make sure to include at least 12 placeholder represented by square brackets, such as [address], [name].",
        scoring: { type: "constraints", checks: [{ type: "min_placeholders", value: 12 }] },
      },
      {
        id: "ifeval-1019",
        category: "Instruction following",
        sourceId: "1019",
        prompt:
          'Given the sentence "Two young boys with toy guns and horns." can you ask a question? Please ensure that your response is in English, and in all lowercase letters. No capital letters are allowed.',
        scoring: { type: "constraints", checks: [{ type: "lowercase" }] },
      },
      {
        id: "ifeval-102",
        category: "Instruction following",
        sourceId: "102",
        prompt:
          'Write a dialogue between two people, one is dressed up in a ball gown and the other is dressed down in sweats. The two are going to a nightly event. Your answer must contain exactly 3 bullet points in the markdown format (use "* " to indicate each bullet).',
        scoring: { type: "constraints", checks: [{ type: "bullet_count", value: 3 }] },
      },
      {
        id: "ifeval-1021",
        category: "Instruction following",
        sourceId: "1021",
        prompt:
          'Write a 2 paragraph critique of the following sentence in all capital letters, no lowercase letters allowed: "If the law is bad, you should not follow it". Label each paragraph with PARAGRAPH X.',
        scoring: {
          type: "constraints",
          checks: [{ type: "uppercase" }, { type: "section_count", marker: "PARAGRAPH", value: 2 }],
        },
      },
      {
        id: "ifeval-1040",
        category: "Instruction following",
        sourceId: "1040",
        prompt:
          "Write me a resume for Matthias Algiers. Use words with all capital letters to highlight key abilities, but make sure that words with all capital letters appear less than 10 times. Wrap the entire response with double quotation marks.",
        scoring: {
          type: "constraints",
          checks: [{ type: "capital_words", min: 1, maxExclusive: 10 }, { type: "wrapped_quotes" }],
        },
      },
    ],
  },
];
