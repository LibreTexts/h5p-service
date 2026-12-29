/**
 * Content storage keyed by LibreTexts Studio's integer content ids.
 *
 * Derived from `MongoS3ContentStorage` in @lumieducation/h5p-mongos3
 * (GPL-3.0-or-later). The logic is upstream's; the change is the identifier.
 *
 * ## Why this exists
 *
 * Upstream stores content under a Mongo `ObjectId`, coercing any supplied id
 * with `new ObjectId(contentId)`. Studio's ids are plain integers, and
 * `new ObjectId("31483")` throws. Two things made that unacceptable rather
 * than merely inconvenient:
 *
 *   1. `/h5p/{id}/embed` is baked into thousands of published LibreTexts
 *      textbook pages, keyed by that integer. It cannot change, and routing it
 *      through a translation table would put a lookup on the one path that must
 *      never fail.
 *   2. Content file S3 keys are `{contentId}/{filename}`. Keeping integers
 *      means the bucket layout matches Studio's `files/h5p/content/{id}/...`
 *      exactly, so migrating 33 GB across ~36k files is a plain `aws s3 sync`
 *      that can be re-run for a delta before cutover. Hex ids would have forced
 *      a per-directory rename of ~30k directories in flight.
 *
 * Mongo accepts any scalar as `_id`, so the content id is stored as a string
 * and no coercion happens anywhere.
 *
 * New content created after the migration draws from a counter seeded above
 * the highest migrated id, so ids stay numeric and never collide with Studio's.
 * The embed route matches `\d+`, so non-numeric ids would be unroutable.
 */
import type MongoDB from "mongodb";
import type { Stream, Readable } from "stream";
import { Upload } from "@aws-sdk/lib-storage";
import type { ObjectCannedACL, S3 } from "@aws-sdk/client-s3";
import {
  H5pError,
  type ContentId,
  type IContentMetadata,
  type IContentStorage,
  type IFileStats,
  type ILibraryName,
  type IUser,
} from "@lumieducation/h5p-server";
import { deleteObjects, sanitizeFilename, validateFilename } from "./S3Utils.js";
import { childLogger } from "../logger.js";

const log = childLogger("content-storage");

export type ContentDocument = {
  _id: string;
  metadata: IContentMetadata;
  parameters: any;
  creator: string;
  /**
   * H5P core's `disabled_features` bitmask, carried over from Studio. Not part
   * of Lumi's content model, so `addContent` must leave it alone. See
   * `embed/displayOptions.ts`.
   */
  disabledFeatures?: number;
  /**
   * Set by Conductor when the activity's visibility is private. The embed,
   * parameters and download then need a capability token. Absent means
   * public, which is every migrated activity. See `auth/privateContent.ts`.
   */
  private?: boolean;
  /**
   * The visibility version when the flag was last pushed or the content was
   * cloned. A reconcile skips content stamped after the version it read.
   */
  visibilityVersion?: number;
};

/** What the embed route reads before rendering, in one query. */
export type EmbedSettings = { disabledFeatures?: number; private: boolean };

export type CounterDocument = { _id: string; seq: number };

export default class IntegerIdContentStorage implements IContentStorage {
  private maxKeyLength: number;

  /**
   * @param counters collection holding the id sequence. Separate from the
   * content collection so an id allocation never contends with a content write.
   * @param options.streamS3 the client file downloads open on, so a full pool
   * of them cannot stall other S3 calls. See `routes/files.ts`.
   */
  constructor(
    private s3: S3,
    private mongodb: MongoDB.Collection<ContentDocument>,
    private counters: MongoDB.Collection<CounterDocument>,
    private options: {
      invalidCharactersRegexp?: RegExp;
      maxKeyLength?: number;
      s3Acl?: ObjectCannedACL;
      s3Bucket: string;
      streamS3?: S3;
    }
  ) {
    // Upstream reserves 22 characters of the 1024-byte key budget for the id
    // and separator.
    this.maxKeyLength =
      options?.maxKeyLength !== undefined ? options.maxKeyLength - 22 : 1002;
  }

  /**
   * `{contentId}/{filename}` — identical in shape to upstream, and now
   * identical to Studio's on-disk layout because the id is the same integer.
   */
  private static getS3Key(contentId: ContentId, filename: string): string {
    const key = `${contentId}/${filename}`;
    if (key.length > 1024) {
      throw new H5pError(
        "mongo-s3-content-storage:filename-too-long",
        { filename },
        400
      );
    }
    return key;
  }

  /**
   * Allocates the next content id.
   *
   * `findOneAndUpdate` with `$inc` is atomic, so concurrent creates cannot
   * receive the same id. The counter is seeded by the migration to sit above
   * the highest id imported from Studio.
   */
  private async nextContentId(): Promise<string> {
    return String(await this.nextSeq("contentId"));
  }

  private async nextSeq(counter: string): Promise<number> {
    const result = await this.counters.findOneAndUpdate(
      { _id: counter },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: "after" }
    );
    const seq = (result as any)?.seq ?? (result as any)?.value?.seq;
    if (typeof seq !== "number") {
      throw new H5pError("mongo-s3-content-storage:mongo-add-update-error", {}, 500);
    }
    return seq;
  }

  async addContent(
    metadata: IContentMetadata,
    content: any,
    user: IUser,
    contentId?: ContentId
  ): Promise<ContentId> {
    const id = contentId ?? (await this.nextContentId());
    try {
      // `$set` rather than upstream's `replaceOne`, so fields Lumi does not
      // model, such as `disabledFeatures`, survive a content save. The three
      // fields Lumi does write are replaced whole, as before. On upsert Mongo
      // takes `_id` from the filter's equality.
      await this.mongodb.updateOne(
        { _id: id },
        { $set: { metadata, parameters: content, creator: user.id } },
        { upsert: true }
      );
      return id;
    } catch (error: any) {
      log.error({ err: error, contentId: id }, "Failed to write content");
      throw new H5pError(
        "mongo-s3-content-storage:mongo-add-update-error",
        {},
        500
      );
    }
  }

  async addFile(
    contentId: ContentId,
    filename: string,
    stream: Stream,
    user: IUser
  ): Promise<void> {
    validateFilename(filename, this.options.invalidCharactersRegexp);
    try {
      await new Upload({
        client: this.s3,
        params: {
          ACL: this.options.s3Acl ?? "private",
          Body: stream as Readable,
          Bucket: this.options.s3Bucket,
          Key: IntegerIdContentStorage.getS3Key(contentId, filename),
          Metadata: { owner: user.id },
        },
      }).done();
    } catch (error: any) {
      log.error({ err: error, contentId, filename }, "S3 upload failed");
      throw new H5pError(
        "mongo-s3-content-storage:s3-upload-error",
        { filename },
        500
      );
    }
  }

  async contentExists(contentId: ContentId): Promise<boolean> {
    const found = await this.mongodb.findOne(
      { _id: String(contentId) },
      { projection: { _id: true } }
    );
    return Boolean(found);
  }

  async deleteContent(contentId: ContentId, user?: IUser): Promise<void> {
    try {
      const filesToDelete = await this.listFiles(contentId, user as IUser);
      await deleteObjects(
        filesToDelete.map((f) =>
          IntegerIdContentStorage.getS3Key(contentId, f)
        ),
        this.options.s3Bucket,
        this.s3
      );
      const result = await this.mongodb.deleteOne({ _id: String(contentId) });
      if (result.deletedCount !== 1) {
        throw new Error("MongoDB document could not be deleted.");
      }
    } catch (error: any) {
      log.error({ err: error, contentId }, "Failed to delete content");
      throw new H5pError(
        "mongo-s3-content-storage:deleting-content-error",
        {},
        500
      );
    }
  }

  async deleteFile(
    contentId: ContentId,
    filename: string,
    _user?: IUser
  ): Promise<void> {
    try {
      await this.s3.deleteObject({
        Bucket: this.options.s3Bucket,
        Key: IntegerIdContentStorage.getS3Key(contentId, filename),
      });
    } catch (error: any) {
      log.error({ err: error, contentId, filename }, "Failed to delete file");
      throw new H5pError(
        "mongo-s3-content-storage:deleting-file-error",
        { filename },
        500
      );
    }
  }

  async fileExists(contentId: ContentId, filename: string): Promise<boolean> {
    validateFilename(filename, this.options.invalidCharactersRegexp);
    if (!contentId) {
      throw new H5pError("mongo-s3-content-storage:content-not-found", {}, 404);
    }
    try {
      await this.s3.headObject({
        Bucket: this.options.s3Bucket,
        Key: IntegerIdContentStorage.getS3Key(contentId, filename),
      });
      return true;
    } catch {
      return false;
    }
  }

  async getFileStats(
    contentId: string,
    filename: string,
    _user: IUser
  ): Promise<IFileStats> {
    validateFilename(filename, this.options.invalidCharactersRegexp);
    try {
      const head = await this.s3.headObject({
        Bucket: this.options.s3Bucket,
        Key: IntegerIdContentStorage.getS3Key(contentId, filename),
      });
      return {
        size: head.ContentLength as number,
        birthtime: head.LastModified as Date,
      };
    } catch {
      throw new H5pError("content-file-missing", { filename, contentId }, 404);
    }
  }

  async getFileStream(
    contentId: ContentId,
    filename: string,
    _user: IUser,
    rangeStart?: number,
    rangeEnd?: number
  ): Promise<Readable> {
    validateFilename(filename, this.options.invalidCharactersRegexp);
    if (!contentId) {
      throw new H5pError("mongo-s3-content-storage:content-not-found", {}, 404);
    }
    const object = await (this.options.streamS3 ?? this.s3).getObject({
      Bucket: this.options.s3Bucket,
      Key: IntegerIdContentStorage.getS3Key(contentId, filename),
      Range:
        rangeStart !== undefined && rangeEnd !== undefined
          ? `bytes=${rangeStart}-${rangeEnd}`
          : undefined,
    });
    return object.Body as Readable;
  }

  async getMetadata(
    contentId: string,
    _user?: IUser
  ): Promise<IContentMetadata> {
    const doc = await this.mongodb.findOne({ _id: String(contentId) });
    if (!doc) {
      throw new H5pError("mongo-s3-content-storage:content-not-found", {}, 404);
    }
    return doc.metadata;
  }

  async getParameters(contentId: string, _user?: IUser): Promise<any> {
    const doc = await this.mongodb.findOne({ _id: String(contentId) });
    if (!doc) {
      throw new H5pError("mongo-s3-content-storage:content-not-found", {}, 404);
    }
    return doc.parameters;
  }

  async getUsage(
    library: ILibraryName
  ): Promise<{ asDependency: number; asMainLibrary: number }> {
    const dependencyMatch = {
      $elemMatch: {
        machineName: library.machineName,
        majorVersion: library.majorVersion,
        minorVersion: library.minorVersion,
      },
    };
    const [asMainLibrary, asDependency] = await Promise.all([
      this.mongodb.countDocuments({
        $and: [
          { "metadata.mainLibrary": library.machineName },
          { "metadata.preloadedDependencies": dependencyMatch },
        ],
      } as any),
      this.mongodb.countDocuments({
        $and: [
          { "metadata.mainLibrary": { $ne: library.machineName } },
          {
            $or: [
              { "metadata.preloadedDependencies": dependencyMatch },
              { "metadata.dynamicDependencies": dependencyMatch },
              { "metadata.editorDependencies": dependencyMatch },
            ],
          },
        ],
      } as any),
    ]);
    return { asMainLibrary, asDependency };
  }

  async listContent(_user?: IUser): Promise<ContentId[]> {
    try {
      const cursor = this.mongodb.find({}, { projection: { _id: true } });
      return (await cursor.toArray()).map((doc) => String(doc._id));
    } catch (error: any) {
      log.error({ err: error }, "Failed to list content");
      throw new H5pError(
        "mongo-s3-content-storage:listing-content-error",
        {},
        500
      );
    }
  }

  async listFiles(contentId: ContentId, _user: IUser): Promise<string[]> {
    const prefix = IntegerIdContentStorage.getS3Key(contentId, "");
    let files: string[] = [];
    try {
      let ret: any;
      do {
        ret = await this.s3.listObjectsV2({
          Bucket: this.options.s3Bucket,
          Prefix: prefix,
          ContinuationToken: ret?.NextContinuationToken,
          MaxKeys: 1000,
        });
        files = files.concat(
          (ret.Contents ?? []).map((c: any) => c.Key.substring(prefix.length))
        );
      } while (ret.IsTruncated && ret.NextContinuationToken);
    } catch {
      // No objects under the prefix is normal for content with no files.
      return [];
    }
    return files;
  }

  sanitizeFilename(filename: string): string {
    return sanitizeFilename(
      filename,
      this.maxKeyLength,
      this.options?.invalidCharactersRegexp
    );
  }

  /**
   * Takes the next content id without creating content, for Conductor to
   * attach to a new Activity before the first save (authoring design, section
   * 4). An id taken and never saved is simply skipped; ids are never reused.
   */
  async allocateContentId(): Promise<string> {
    return this.nextContentId();
  }

  /**
   * Copies content into a new id: the stored metadata, parameters and display
   * options as they are, and every file under `{sourceId}/` by S3 CopyObject.
   * The copy starts private, like a first save. Parameters are copied raw,
   * not filtered, because display filters them on every read.
   *
   * Throws 404 when the source is missing and 409 when the target already
   * holds content. Any later failure removes the partial copy.
   *
   * @param title replaces the copied metadata title when given
   */
  async copyContent(sourceId: ContentId, targetId: ContentId, user: IUser, title?: string): Promise<void> {
    const source = await this.mongodb.findOne({ _id: String(sourceId) });
    if (!source) {
      throw new H5pError("mongo-s3-content-storage:content-not-found", {}, 404);
    }
    try {
      await this.mongodb.insertOne({
        _id: String(targetId),
        metadata: title === undefined ? source.metadata : { ...source.metadata, title },
        parameters: source.parameters,
        creator: user.id,
        ...(typeof source.disabledFeatures === "number" ? { disabledFeatures: source.disabledFeatures } : {}),
        private: true,
        visibilityVersion: await this.nextSeq("visibility"),
      } as any);
    } catch (error: any) {
      if (error?.code === 11000) {
        throw new H5pError("mongo-s3-content-storage:content-exists", {}, 409);
      }
      throw error;
    }
    try {
      for (const filename of await this.listFiles(sourceId, user)) {
        await this.s3.copyObject({
          Bucket: this.options.s3Bucket,
          // CopySource must be URL-encoded; keep the separators literal.
          CopySource: [this.options.s3Bucket, ...IntegerIdContentStorage.getS3Key(sourceId, filename).split("/")]
            .map(encodeURIComponent)
            .join("/"),
          Key: IntegerIdContentStorage.getS3Key(targetId, filename),
          ACL: this.options.s3Acl ?? "private",
        });
      }
    } catch (error: any) {
      log.error({ err: error, sourceId, targetId }, "Content file copy failed");
      await this.deleteContent(targetId, user).catch((cleanupErr: unknown) =>
        log.error({ err: cleanupErr, contentId: targetId }, "Could not remove a partial copy")
      );
      throw new H5pError("mongo-s3-content-storage:s3-upload-error", { filename: "" }, 500);
    }
  }

  /**
   * Raises the id counter so newly created content never reuses a Studio id.
   * Called by the migration once content is imported.
   */
  async seedCounter(atLeast: number): Promise<void> {
    await this.counters.updateOne(
      { _id: "contentId" },
      { $max: { seq: atLeast } },
      { upsert: true }
    );
  }

  /**
   * The content's `disabled_features` bitmask, or undefined when none is
   * stored (or the content does not exist; the player reports that itself).
   */
  async getDisabledFeatures(contentId: ContentId): Promise<number | undefined> {
    return (await this.getEmbedSettings(contentId)).disabledFeatures;
  }

  /**
   * The display options bitmask and the private flag, read together so the
   * embed route checks access without an extra query.
   */
  async getEmbedSettings(contentId: ContentId): Promise<EmbedSettings> {
    const doc = await this.mongodb.findOne(
      { _id: String(contentId) },
      { projection: { _id: false, disabledFeatures: true, private: true } }
    );
    return {
      disabledFeatures: typeof doc?.disabledFeatures === "number" ? doc.disabledFeatures : undefined,
      private: doc?.private === true,
    };
  }

  /** Whether Conductor has marked the content private. False when absent. */
  async isPrivate(contentId: ContentId): Promise<boolean> {
    return (await this.getEmbedSettings(contentId)).private;
  }

  /**
   * Marks existing content private or public. Never creates a document, for
   * the same reason as `setDisabledFeatures`.
   */
  async setPrivate(contentId: ContentId, value: boolean): Promise<void> {
    const visibilityVersion = await this.nextSeq("visibility");
    const result = await this.mongodb.updateOne(
      { _id: String(contentId) },
      value
        ? { $set: { private: true, visibilityVersion } }
        : { $set: { visibilityVersion }, $unset: { private: "" } }
    );
    if (result.matchedCount !== 1) {
      throw new H5pError("mongo-s3-content-storage:content-not-found", {}, 404);
    }
  }

  /**
   * The current visibility version. Conductor reads it before listing its
   * private activities and hands it back to `replacePrivateSet`.
   */
  async getVisibilityVersion(): Promise<number> {
    const doc = await this.counters.findOne({ _id: "visibility" });
    return doc?.seq ?? 0;
  }

  /**
   * Makes `contentIds` the complete set of private content: marks each of
   * them and clears every other. Conductor's reconcile job sends its full
   * list, so a missed push is repaired on the next run.
   *
   * Content pushed or cloned after `version` is left alone: Conductor's list
   * was read before that change, so it cannot reflect it.
   *
   * @returns how many documents changed each way, and the ids that have no
   * content (an activity whose first save never happened, or a stale id).
   */
  async replacePrivateSet(
    contentIds: string[],
    version: number
  ): Promise<{ marked: number; cleared: number; unknown: string[] }> {
    const ids = [...new Set(contentIds)];
    // Matches an absent stamp too, which is every migrated activity.
    const notNewer = { visibilityVersion: { $not: { $gt: version } } };
    const marked = await this.mongodb.updateMany(
      { _id: { $in: ids }, private: { $ne: true }, ...notNewer },
      { $set: { private: true } }
    );
    const cleared = await this.mongodb.updateMany(
      { _id: { $nin: ids }, private: true, ...notNewer },
      { $unset: { private: "" } }
    );
    const found = new Set(
      (await this.mongodb.find({ _id: { $in: ids } }, { projection: { _id: true } }).toArray()).map(
        (doc) => doc._id
      )
    );
    return {
      marked: marked.modifiedCount,
      cleared: cleared.modifiedCount,
      unknown: ids.filter((id) => !found.has(id)),
    };
  }

  /**
   * Stores the `disabled_features` bitmask on existing content. Never creates
   * a document: a bitmask without content would make `contentExists` lie.
   */
  async setDisabledFeatures(contentId: ContentId, disabledFeatures: number): Promise<void> {
    const result = await this.mongodb.updateOne(
      { _id: String(contentId) },
      { $set: { disabledFeatures } }
    );
    if (result.matchedCount !== 1) {
      throw new H5pError("mongo-s3-content-storage:content-not-found", {}, 404);
    }
  }
}
