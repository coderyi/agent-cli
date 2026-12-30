import path from "node:path";

export interface ReadApprovalScope {
  readonly path: string;
  readonly includeDescendants: boolean;
}

export class ApprovalStore {
  readonly #approvedActions = new Set<string>();
  readonly #readScopes: ReadApprovalScope[] = [];

  isActionApproved(key: string): boolean {
    return this.#approvedActions.has(key);
  }

  approveAction(key: string): void {
    this.#approvedActions.add(key);
  }

  isReadApproved(targetPath: string): boolean {
    return this.#readScopes.some((scope) => isPathCoveredByScope(scope, targetPath));
  }

  approveRead(scope: ReadApprovalScope): void {
    if (this.#readScopes.some((current) => current.path === scope.path
      && current.includeDescendants === scope.includeDescendants)) {
      return;
    }

    this.#readScopes.push(scope);
  }

  getApprovedReadPaths(): readonly string[] {
    return this.#readScopes.map((scope) => scope.path);
  }
}

function isPathCoveredByScope(scope: ReadApprovalScope, targetPath: string): boolean {
  if (scope.path === targetPath) {
    return true;
  }

  if (!scope.includeDescendants) {
    return false;
  }

  const relative = path.relative(scope.path, targetPath);
  return relative.length > 0 && relative !== ".." && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}
