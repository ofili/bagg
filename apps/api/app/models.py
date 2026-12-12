
"""Import every SQLAlchemy model so the mapper registry is complete.

SQLAlchemy resolves string-based relationship targets through the class
registry populated by imports. Every ORM entrypoint must import this
module before issuing queries.
"""

import app.domains.activation.models
import app.domains.admin_auth.auth_models
import app.domains.admin_auth.models
import app.domains.admin_auth.security_settings
import app.domains.attachments.models  # noqa: F401
import app.domains.audit.models
import app.domains.auth.models
import app.domains.billing.models
import app.domains.clients.models
import app.domains.compliance.models
import app.domains.control_plane.rbac.models
import app.domains.control_plane.security_models  # noqa: F401
import app.domains.documents.models
import app.domains.engagements.models
import app.domains.entitlements.models
import app.domains.expenses.models
import app.domains.invoices.models
import app.domains.invoices.recall_models
import app.domains.lifecycle.models
import app.domains.notifications.models
import app.domains.onboarding.models
import app.domains.payments.models
import app.domains.quotes.models
import app.domains.receipts.models
import app.domains.recurring_invoices.models
import app.domains.reminders.models
import app.domains.security.models
import app.domains.sharing.models
import app.domains.sharing.secret_models
import app.domains.team.models  # noqa: F401
import app.domains.workspaces.models
import app.integrations.email_models
import app.jobs.heartbeat_models  # noqa: F401
