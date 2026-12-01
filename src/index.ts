// Client
export { YouTrackClient, type YouTrackClientOptions } from "./client.js";

// Errors & warnings
export {
  ErrorCodes,
  YouTrackError,
  isYouTrackError,
  type ErrorCode,
  type ErrorDetails,
  type Warning,
  type YouTrackErrorOptions,
} from "./errors.js";

// Input validation & IDs
export {
  checkToken,
  isHubId,
  isInternalId,
  isProjectCode,
  parseAddress,
  parseArticleId,
  parseChildId,
  parseIssueId,
  parseLogin,
  parseOwner,
  parseProjectCode,
  type ArticleId,
  type IssueId,
  type Owner,
  type OwnerInput,
  type OwnerKind,
} from "./validation.js";

// FieldType & value encoding/decoding
export {
  FieldType,
  ValueTypes,
  allValueKeys,
  fieldType,
  formatDayUtc,
  formatDurationMinutes,
  formatMomentUtc,
  noonUtcMillis,
  type EncodedValue,
  type FieldValue,
  type ValueType,
} from "./field-type.js";

// Fields expression parser & formatter
export {
  checkKey,
  cloneFields,
  formatFields,
  mergeField,
  parseFields,
  withFields,
  type ParseFieldsOptions,
  type RequestedField,
} from "./fields-expr.js";

// Pagination
export {
  DEFAULT_LIMIT,
  parsePage,
  type NormalizedPage,
  type Page,
  type PageResult,
} from "./page.js";

// Cache
export {
  FileMetadataCache,
  MemoryMetadataCache,
  NoopMetadataCache,
  type CatalogueField,
  type FileMetadataCacheOptions,
  type MetadataCache,
  type ProjectField,
} from "./cache.js";

// Transport types
export {
  readableQuery,
  type FetchFn,
  type RawRequestOptions,
  type RawResponse,
  type RequestOptions,
} from "./transport.js";

// Services & domain types
export {
  IssuesService,
  fieldTexts,
  findIssueField,
  type FieldWrite,
  type Issue,
  type IssueField,
  type IssueInput,
  type IssueLink,
  type IssueRef,
  type IssueUpdate,
  type LinkTypeInfo,
  type ListIssuesOptions,
  type ProjectRef,
  type ShowIssueOptions,
} from "./services/issues.js";

export {
  ArticlesService,
  type ArticleInput,
  type ArticleUpdate,
  type ListArticlesOptions,
  type ShowArticleOptions,
} from "./services/articles.js";

export {
  CommentsService,
  allComments,
  lastComments,
  type CommentsSelection,
  type ListCommentsOptions,
  type WriteOptions,
} from "./services/comments.js";

export {
  AttachmentsService,
  type AttachmentUpload,
  type DeletedAttachment,
  type DownloadedAttachment,
  type ListAttachmentsOptions,
} from "./services/attachments.js";

export {
  LinksService,
  type LinkDirection,
  type LinkRemovedResult,
  type LinksListResult,
  type ListLinksOptions,
} from "./services/links.js";

export {
  TagsService,
  type ListTagsOptions,
  type PrintedTag,
  type TagAddedResult,
  type TagOptions,
  type TagRef,
  type TagRemovedResult,
  type TagSharing,
} from "./services/tags.js";

export {
  WorkItemsService,
  type AttributeWrite,
  type DeletedWorkItem,
  type ListWorkItemsOptions,
  type WorkItemInput,
  type WorkItemUpdate,
} from "./services/work-items.js";

export {
  ARTICLE_ACTIVITY_CATEGORIES,
  ActivitiesService,
  ISSUE_ACTIVITY_CATEGORIES,
  type ActivityCategory,
  type ArticleActivityCategory,
  type IssueActivityCategory,
  type ListActivitiesOptions,
} from "./services/activities.js";

export {
  ProjectsService,
  type ListProjectsOptions,
  type ShowProjectOptions,
} from "./services/projects.js";

export {
  FieldsService,
  type BundleValue,
  type CatalogOptions,
  type FieldBundle,
  type ListFieldsOptions,
  type ProjectMetadata,
  type ShowFieldOptions,
} from "./services/fields.js";

export {
  UsersService,
  type FindUsersOptions,
  type ListUsersOptions,
  type ShowUserOptions,
  type User,
} from "./services/users.js";
