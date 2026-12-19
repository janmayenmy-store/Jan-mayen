/** A business-rule violation with a message that is safe and useful to show to the user (HTTP 422). */
export class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}
