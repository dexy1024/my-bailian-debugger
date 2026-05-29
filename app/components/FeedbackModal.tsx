"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FeedbackPayload, FeedbackSuccessResponse } from "@/app/lib/types";

const PRESET_TAGS = [
  "天气等不可抗力",
  "竞品突发动作",
  "供应链/断货",
  "系统数据延迟",
  "其他",
] as const;

const MAX_COMMENT_LENGTH = 200;

const TOAST_MESSAGE = "收到吐槽！已将反馈转化为 AI 训练数据";

/** 独立 Demo 默认身份，不依赖业务页或 AI 裁判 */
export const DEMO_FEEDBACK_REPORT_ID = "demo-report-standalone";
export const DEMO_FEEDBACK_USER_ID = "demo-operator";

type FeedbackModalProps = {
  /** 不传则使用 Demo mock，便于单独演示 */
  reportId?: string;
  userId?: string;
  /** 触发按钮文案，默认「一键吐槽」 */
  triggerLabel?: string;
  /** 覆盖触发按钮的 Tailwind 类名（如深色表格内） */
  triggerClassName?: string;
};

export function FeedbackModal({
  reportId = DEMO_FEEDBACK_REPORT_ID,
  userId = DEMO_FEEDBACK_USER_ID,
  triggerLabel = "一键吐槽",
  triggerClassName,
}: FeedbackModalProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [comment, setComment] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [toastVisible, setToastVisible] = useState(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback(() => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToastVisible(true);
    toastTimerRef.current = setTimeout(() => {
      setToastVisible(false);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const resetForm = useCallback(() => {
    setSelectedTags([]);
    setComment("");
  }, []);

  const openModal = useCallback(() => {
    resetForm();
    setIsOpen(true);
  }, [resetForm]);

  const closeModal = useCallback(() => {
    if (isSubmitting) return;
    setIsOpen(false);
  }, [isSubmitting]);

  const toggleTag = useCallback((tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  }, []);

  const handleCommentChange = useCallback((value: string) => {
    if (value.length <= MAX_COMMENT_LENGTH) {
      setComment(value);
    }
  }, []);

  const handleSubmit = useCallback(async () => {
    if (selectedTags.length === 0 || isSubmitting) return;

    const payload: FeedbackPayload = {
      reportId,
      userId,
      tags: selectedTags,
      comment,
    };

    setIsSubmitting(true);
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await res.json()) as FeedbackSuccessResponse | { code: number; message: string };

      if (!res.ok || data.code !== 200) {
        const msg = "message" in data ? data.message : "提交失败，请稍后重试";
        window.alert(msg);
        return;
      }

      setIsOpen(false);
      resetForm();
      showToast();
    } catch {
      window.alert("网络异常，请稍后重试");
    } finally {
      setIsSubmitting(false);
    }
  }, [comment, isSubmitting, reportId, resetForm, selectedTags, showToast, userId]);

  const canSubmit = selectedTags.length > 0 && !isSubmitting;

  return (
    <>
      <button
        type="button"
        onClick={openModal}
        className={
          triggerClassName ??
          "inline-flex items-center justify-center rounded-md border border-transparent px-3 py-1.5 text-sm font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-400"
        }
      >
        {triggerLabel}
      </button>

      {isOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="presentation"
        >
          <button
            type="button"
            aria-label="关闭弹窗"
            className="absolute inset-0 bg-black/40 backdrop-blur-[1px]"
            onClick={closeModal}
            disabled={isSubmitting}
          />

          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="feedback-modal-title"
            className="relative z-10 w-full max-w-md rounded-xl border border-zinc-200 bg-white p-6 shadow-xl"
          >
            <h2
              id="feedback-modal-title"
              className="text-lg font-semibold tracking-tight text-zinc-900"
            >
              客观因素反馈
            </h2>
            <p className="mt-1 text-sm text-zinc-500">
              帮助我们记录导致 AI 误判的外部因素，用于改进评估模型。
            </p>

            <div className="mt-5">
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-500">
                选择标签（可多选）
              </p>
              <div className="flex flex-wrap gap-2">
                {PRESET_TAGS.map((tag) => {
                  const selected = selectedTags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleTag(tag)}
                      disabled={isSubmitting}
                      className={`rounded-full border px-3 py-1.5 text-sm transition-colors ${
                        selected
                          ? "border-blue-500 bg-blue-100 text-blue-900"
                          : "border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-300"
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-5">
              <label
                htmlFor="feedback-comment"
                className="mb-2 block text-xs font-medium uppercase tracking-wide text-zinc-500"
              >
                补充说明（选填）
              </label>
              <textarea
                id="feedback-comment"
                value={comment}
                onChange={(e) => handleCommentChange(e.target.value)}
                disabled={isSubmitting}
                rows={4}
                placeholder="简要描述当时的情况…"
                className="w-full resize-none rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-blue-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100"
              />
              <p className="mt-1 text-right text-xs text-zinc-400">
                {comment.length}/{MAX_COMMENT_LENGTH}
              </p>
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeModal}
                disabled={isSubmitting}
                className="rounded-md px-4 py-2 text-sm font-medium text-zinc-600 transition-colors hover:bg-zinc-100 disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={!canSubmit}
                className="inline-flex min-w-[7rem] items-center justify-center rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {isSubmitting ? "发送中…" : "发送吐槽"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div
        role="status"
        aria-live="polite"
        className={`pointer-events-none fixed bottom-6 left-1/2 z-[60] -translate-x-1/2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 shadow-lg transition-all duration-300 ${
          toastVisible
            ? "translate-y-0 opacity-100"
            : "translate-y-2 opacity-0"
        }`}
      >
        {TOAST_MESSAGE}
      </div>
    </>
  );
}
