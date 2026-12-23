"use client";

import React, { useState } from "react";
import { Check, Copy } from "lucide-react";
import { TEMPLATE_COPIES } from "@/lib/whatsapp-template-copy";
import { card, quietButton } from "./ui-kit";

/** Ready-to-submit template text for Meta, with the sample for each variable. */
export function TemplateCopyCard() {
  const [copied, setCopied] = useState("");
  return (
    <section className={card}>
      <h2 className="text-base font-bold text-slate-900">Template text to submit to Meta</h2>
      <p className="mt-1 max-w-prose text-sm text-slate-600">
        In WhatsApp Manager, create each one as category Utility, language English. Paste the text as it is
        and use the samples below when Meta asks for them.
      </p>
      <div className="mt-3 divide-y divide-hairline">
        {TEMPLATE_COPIES.map((copy) => (
          <details key={copy.name} className="py-3">
            <summary className="cursor-pointer text-sm font-semibold text-slate-900">
              <code>{copy.name}</code>
              <span className="block pl-4 text-sm font-normal text-slate-600">{copy.use}</span>
            </summary>
            <pre className="mt-3 rounded-lg bg-group p-3 font-sans text-sm whitespace-pre-wrap text-slate-900">
              {copy.body}
            </pre>
            <button
              type="button"
              className={`${quietButton} mt-2`}
              onClick={() =>
                void navigator.clipboard.writeText(copy.body).then(() => setCopied(copy.name), () => undefined)
              }
            >
              {copied === copy.name ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
              {copied === copy.name ? "Copied" : "Copy text"}
            </button>
            <dl className="mt-3 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
              {copy.variables.map((variable, index) => (
                <div key={variable.label} className="flex gap-2">
                  <dt className="shrink-0 text-slate-600">
                    {`{{${index + 1}}}`} {variable.label}:
                  </dt>
                  <dd className="min-w-0 font-medium break-words text-slate-900">{variable.sample}</dd>
                </div>
              ))}
            </dl>
          </details>
        ))}
      </div>
    </section>
  );
}
