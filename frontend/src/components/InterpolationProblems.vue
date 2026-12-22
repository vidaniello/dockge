<template>
    <div v-if="messages.length > 0">
        <div v-for="item in messages" :key="item.key" class="interpolation-problem" :class="item.type">
            <font-awesome-icon icon="exclamation-circle" class="me-1" />
            {{ item.text }}
        </div>
    </div>
</template>

<script>
/**
 * Variables of compose.yaml without a value (see common/compose-interpolation.ts)
 */
export default {
    props: {
        problems: {
            type: Array,
            required: true,
        },
    },
    computed: {
        /**
         * The same variable can be used in many places: one line each
         * @returns {{key: string, type: string, text: string}[]} Lines
         */
        messages() {
            const result = new Map();
            for (const { type, name, message } of this.problems) {
                const key = [ type, name, message ].join("|");
                let text;
                if (type === "required") {
                    text = message ? this.$t("variableRequiredMessage", [ name, message ]) : this.$t("variableRequired", [ name ]);
                } else if (type === "unset") {
                    text = this.$t("variableUnset", [ name ]);
                } else {
                    text = this.$t("variableInvalid", [ message ]);
                }
                result.set(key, {
                    key,
                    type,
                    text,
                });
            }
            return [ ...result.values() ];
        },
    },
};
</script>

<style lang="scss" scoped>
@import "../styles/vars.scss";

.interpolation-problem {
    font-size: 13px;
    color: $danger;
    overflow-wrap: anywhere;

    &.unset {
        color: var(--muted-text);
    }
}
</style>
