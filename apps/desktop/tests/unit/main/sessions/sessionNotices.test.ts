// Every notice SessionManager raises is about one session and says which (§5.10 session windows): the window that holds the session
// shows it, and a window showing something else starts it with the session's title. The signature makes the id a required argument,
// so a new call site has to choose it or null; this reads the source so that no site passes null, or another session's id, by
// accident. The integration tests drive most of these notices through the fake or scripted CLI and check the id they carry
// (tests/integration/sessions/*); the rest (a failed interrupt, restart, queued send or resume) are pinned here.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SOURCE = path.join(__dirname, '../../../../src/main/sessions/SessionManager.ts');

interface NoticeCall { line: number; args: string[] }

function noticeCalls(): NoticeCall[] {
  const file = ts.createSourceFile(SOURCE, fs.readFileSync(SOURCE, 'utf8'), ts.ScriptTarget.Latest, true);
  const out: NoticeCall[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.ThisKeyword
      && node.expression.name.text === 'notice') {
      out.push({ line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, args: node.arguments.map((a) => a.getText(file)) });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

describe('SessionManager notices name their session', () => {
  it('all fourteen pass the id of the session they are about: its Live\'s, or the conversation the method was called for', () => {
    const calls = noticeCalls();
    expect(calls).toHaveLength(14);   // twelve, and a Grok session's two: a queued batch it refused, the id grok took instead of ours
    for (const c of calls) {
      expect(c.args, `SessionManager.ts:${c.line}`).toHaveLength(3);
      expect(['live.id', 'conversationId'], `SessionManager.ts:${c.line}`).toContain(c.args[2]);
    }
  });
});
