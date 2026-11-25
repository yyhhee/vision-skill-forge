import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ImageFailureDetails } from "../../src/components/authoring/ImageFailureDetails";

afterEach(cleanup);
const mismatch = {
  version: "rex-protocol.1",
  reason: "unmapped_phrase",
  finish_reason: "stop",
  response_characters: 272,
  requested_phrase_count: 2,
  requested_phrases: ["overturned vehicle", "damaged vehicle"],
  unexpected_phrase_count: 1,
  unexpected_phrases: ["upturned vehicle"],
  complete_box_count: 0,
  distinct_box_count: 0,
  max_identical_box_repetitions: 0,
};
const failure = (diagnostics: unknown) => ({
  code: "model_protocol",
  diagnostics,
});

it("leaves old runs and unrelated failures to their existing general error", () => {
  const { container, rerender } = render(
    <ImageFailureDetails
      error={{ code: "model_protocol", message: "原有通用错误" }}
    />,
  );
  expect(container).toBeEmptyDOMElement();
  rerender(
    <ImageFailureDetails
      error={{ code: "execution", diagnostics: mismatch }}
    />,
  );
  expect(container).toBeEmptyDOMElement();
});

it("shows exact class drift in collapsed details without treating None as zero success", () => {
  const error = failure(mismatch);
  const snapshot = JSON.stringify(error);
  render(<ImageFailureDetails error={error} />);
  const details = screen.getByLabelText("模型响应失败详情");
  expect(details).not.toHaveAttribute("open");
  fireEvent.click(screen.getByText("为何未采用这次结果"));
  expect(
    screen.getByRole("region", { name: "本次请求类别" }),
  ).toHaveTextContent("overturned vehicle");
  expect(
    screen.getByRole("region", { name: "模型返回的未请求类别" }),
  ).toHaveTextContent("upturned vehicle");
  expect(screen.getByText(/本次未采用任何检测框/)).toHaveTextContent(
    "没有生成业务结果",
  );
  expect(screen.getByText(/本次未采用任何检测框/)).toHaveTextContent(
    "不会自动重试",
  );
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(JSON.stringify(error)).toBe(snapshot);
});

it("explains repetition as response statistics instead of partial detections", () => {
  render(
    <ImageFailureDetails
      error={failure({
        ...mismatch,
        reason: "truncated_response",
        finish_reason: "length",
        unexpected_phrase_count: 0,
        unexpected_phrases: [],
        complete_box_count: 390,
        distinct_box_count: 40,
        max_identical_box_repetitions: 343,
      })}
    />,
  );
  fireEvent.click(screen.getByText("为何未采用这次结果"));
  expect(screen.getByText(/完整坐标组：390/)).toHaveTextContent(
    "不能作为检测结果",
  );
  expect(screen.getByText(/最多重复343次/)).toHaveTextContent(
    "不代表检测到了相同数量的实例",
  );
  expect(screen.getByText(/本次未采用任何检测框/)).toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "模型返回的未请求类别" }),
  ).not.toBeInTheDocument();
});

it("does not repeat a lone coordinate as a duplication warning", () => {
  render(
    <ImageFailureDetails
      error={failure({
        ...mismatch,
        reason: "truncated_response",
        complete_box_count: 1,
        distinct_box_count: 1,
        max_identical_box_repetitions: 1,
      })}
    />,
  );
  expect(screen.queryByText(/最多重复/)).not.toBeInTheDocument();
});

it.each([
  { ...mismatch, reason: "new-unknown-reason https://private.invalid" },
  { ...mismatch, finish_reason: "Bearer private-key" },
  { ...mismatch, complete_box_count: -1 },
  { ...mismatch, distinct_box_count: 1 },
  { ...mismatch, requested_phrases: "dump raw response" },
  { ...mismatch, unexpected_phrases: ["a".repeat(121)] },
  { ...mismatch, unexpected_phrases: Array(9).fill("alpha") },
  { ...mismatch, response_characters: Number.POSITIVE_INFINITY },
])(
  "ignores invalid/untrusted diagnostic shapes rather than dumping them",
  (bad) => {
    const { container } = render(<ImageFailureDetails error={failure(bad)} />);
    expect(container).toBeEmptyDOMElement();
  },
);

it("redacts labels again at the display boundary and ignores extra provider fields", () => {
  const hidden = [
    "https://private.invalid/?api_key=sensitive",
    "C:\\private\\credential",
    "sk-private-value",
    "Bearer private-value",
    "private\nvalue",
  ];
  const { container } = render(
    <ImageFailureDetails
      error={failure({
        ...mismatch,
        requested_phrase_count: hidden.length,
        requested_phrases: hidden,
        unexpected_phrases: ["a".repeat(40)],
        raw_response: "provider raw secret never displayed",
      })}
    />,
  );
  for (const value of hidden)
    expect(container.textContent).not.toContain(value);
  expect(container.textContent).not.toContain("provider raw secret");
  expect(screen.getAllByText("[类别名已隐藏]")).toHaveLength(6);
  expect(screen.getByText(/没有生成业务结果/)).toBeInTheDocument();
});
