/** 一键吐槽提交体 */
export type FeedbackPayload = {
  reportId: string;
  userId: string;
  tags: string[];
  comment: string;
};

/** 吐槽接口成功响应 */
export type FeedbackSuccessResponse = {
  code: 200;
  message: string;
  data: { feedbackId: number };
};

/** 吐槽接口错误响应 */
export type FeedbackErrorResponse = {
  code: number;
  message: string;
};
