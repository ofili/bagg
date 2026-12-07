from urllib.parse import urlsplit


def _clean(value: object) -> str:
    if value is None:
        return ""
    return str(value).strip()


def payment_profile_methods(values: object) -> list[str]:
    """
    Return the usable payment methods represented by a profile.

    `values` may be a dictionary, Pydantic model or SQLAlchemy model.
    Incomplete structured methods are rejected rather than silently
    presenting partial payment instructions to clients.
    """
    if isinstance(values, dict):
        get_value = values.get
    else:
        get_value = lambda key, default=None: getattr(values, key, default)

    bank_name = _clean(get_value("bank_name"))
    account_name = _clean(get_value("account_name"))
    account_number = _clean(get_value("account_number"))
    payment_link = _clean(get_value("payment_link"))
    mobile_money_number = _clean(get_value("mobile_money_number"))
    instructions = _clean(get_value("instructions"))

    bank_started = any((bank_name, account_number))
    bank_complete = all((bank_name, account_name, account_number))

    if bank_started and not bank_complete:
        raise ValueError(
            "Bank transfer details require bank name, account name "
            "and account number."
        )

    mobile_started = bool(mobile_money_number)
    mobile_complete = bool(mobile_money_number and account_name)

    if mobile_started and not mobile_complete:
        raise ValueError(
            "Mobile money details require both account name " "and mobile money number."
        )

    methods: list[str] = []

    if bank_complete:
        methods.append("bank_transfer")

    if payment_link:
        parsed = urlsplit(payment_link)

        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.netloc
            or not parsed.hostname
        ):
            raise ValueError("Payment link must be a valid HTTP or HTTPS URL.")

        methods.append("payment_link")

    if mobile_complete:
        methods.append("mobile_money")

    if not methods and instructions:
        methods.append("instructions")

    if not methods:
        raise ValueError(
            "Add complete bank details, a payment link, mobile money "
            "details or payment instructions before saving."
        )

    return methods


def is_payment_profile_usable(values: object) -> bool:
    try:
        return bool(payment_profile_methods(values))
    except (TypeError, ValueError):
        return False


def normalise_payment_link(value: object) -> str | None:
    """
    Return the payment link to store, or None when it is blank.

    Writes are HTTPS-only. Clients open this link from an invoice, so an
    http address can be rewritten in transit and point at an attacker's
    page. Reads stay permissive on purpose: a profile saved before this
    rule keeps working and stays readable, and settings asks the owner to
    replace the link instead of silently dropping it.
    """
    clean = _clean(value)

    if not clean:
        return None

    try:
        parsed = urlsplit(clean)
        hostname = parsed.hostname
    except ValueError as exc:
        raise ValueError("The payment link is not a valid URL.") from exc

    if (
        parsed.scheme.lower() != "https"
        or not hostname
        or parsed.username
        or parsed.password
    ):
        raise ValueError("The payment link must use a valid HTTPS address.")

    return clean
