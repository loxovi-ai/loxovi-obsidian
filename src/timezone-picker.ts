import { App, SuggestModal } from 'obsidian';
import { TimezoneChoice, matchesTimezone, timezoneChoices } from './timezone';
import { getLang, t } from './i18n';

/** Searchable time zone list (design §4): city in the interface language, grey IANA ID, UTC offset on the right. */
export class TimezonePicker extends SuggestModal<TimezoneChoice> {
  private choices: TimezoneChoice[];
  constructor(app: App, private current: string, private choose: (timezone: string) => void) {
    super(app);
    this.choices = timezoneChoices(current, getLang());
    this.modalEl.addClass('loxovi-timezone-picker');
    this.limit = 1000;
    this.setPlaceholder(t('settings.timezoneSearch'));
    this.setInstructions([{ command: '', purpose: t('settings.timezoneHint') }]);
  }
  getSuggestions(query: string): TimezoneChoice[] { return this.choices.filter(c => matchesTimezone(c, query)); }
  renderSuggestion(item: TimezoneChoice, el: HTMLElement): void {
    el.addClass('loxovi-tz-row');
    if (item.value === this.current) el.addClass('is-current');
    const main = el.createDiv({ cls: 'loxovi-tz-main' });
    main.createSpan({ cls: 'loxovi-tz-city', text: item.city });
    if (item.id) main.createSpan({ cls: 'loxovi-tz-id', text: item.id });
    el.createSpan({ cls: 'loxovi-tz-offset', text: item.offset });
  }
  onChooseSuggestion(item: TimezoneChoice): void { this.choose(item.value); }
}
