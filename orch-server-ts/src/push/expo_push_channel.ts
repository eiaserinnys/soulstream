import type { NotificationChannel, NotificationMessage } from "../notifications/notification_dispatcher.js";
import type { PushDeviceToken, PushNotifierOptions, PushSendResult } from "./push_notifier.js";

export class ExpoPushChannel implements NotificationChannel {
  constructor(
    private readonly options: Pick<PushNotifierOptions, "repository" | "provider">,
    private readonly warn: PushNotifierOptions["onWarning"],
  ) {}

  async send(email: string, { title, body, data }: NotificationMessage): Promise<boolean> {
    if (data.kind === "activity_update") return false;
    let tokens: readonly PushDeviceToken[];
    try {
      tokens = await this.options.repository.listTokens(email);
    } catch (error) {
      this.warn(`Push token lookup failed for ${email}`, error);
      return false;
    }
    const results = await Promise.all(tokens.map(async ({ deviceId, expoToken }) => {
      let result: PushSendResult;
      try {
        result = await this.options.provider.send(expoToken, title, body, data);
      } catch (error) {
        this.warn(`Push send failed for ${email}/${deviceId}`, error);
        return false;
      }
      if (result.invalidToken) {
        try {
          await this.options.repository.deleteToken(email, deviceId);
        } catch (error) {
          this.warn(`Push token cleanup failed for ${email}/${deviceId}`, error);
        }
      } else if (!result.ok) {
        this.warn(`Push send rejected for ${email}/${deviceId}: ${result.error ?? "unknown"}`);
      }
      return result.ok;
    }));
    return results.some(Boolean);
  }

}
