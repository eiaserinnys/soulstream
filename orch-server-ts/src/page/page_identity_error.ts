export function pageIdentityError(error: unknown) {
  const failure = error as { code?: string; constraint_name?: string; message?: string };
  if (failure?.code === "23505" && failure.constraint_name === "uq_pages_title_key") {
    return { status: 409, code: "TITLE_TAKEN", message: "This title is already used. Choose another." };
  }
  if (failure?.code === "BUILT_IN_FOLDER") {
    return { status: 403, code: failure.code, message: failure.message ?? "Built-in folder" };
  }
}
